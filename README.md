# @lifedaily/ai-gateway

TypeScript SDK for the LifeDaily AI Gateway: models, chat (tools, JSON output, web search), deep
agents (threads, tools, images), images (generate, upscale, remove background), embeddings,
audio (transcription, speech, analysis, transforms, stems), video, music, web fetch/search/crawl,
voice and phone calls, background jobs, schedules and webhooks, the knowledge base (RAG), stored
files and usage reports. Zero dependencies; runs on Node 20+,
Deno, Bun, Supabase Edge Functions, Cloudflare Workers and Vercel.

**Server-side only.** The API key is a secret. Use the SDK in your server (an API route, an Edge
Function, a worker) and send your own UI only the results. In a browser the client throws
unless you pass `dangerouslyAllowBrowser: true` (local experiments with a throwaway key only).

## Install

From GitHub (the tag ships the built `dist/`, so no build step runs):

```jsonc
// package.json of the server package (e.g. lcs/worker)
"dependencies": { "@lifedaily/ai-gateway": "github:kioas332/lifedaily-ai-gateway-sdk#v0.4.1" }
```

For work on the SDK itself, point at a checkout instead (`file:../../ai-gateway/sdk/typescript`)
and run `pnpm install && pnpm build` there after changes.

### Supabase Edge Functions (Deno): vendor a pinned copy

A sibling `file:` path doesn't exist in CI, so Edge Functions commit a copy instead:

```bash
cd ai-gateway/sdk/typescript
pnpm vendor ../../../life-os/supabase/functions/_shared/ai-gateway
```

It builds, then copies `*.js`, `*.d.ts` and a `VERSION` file (package version and date) into the
directory, replacing an earlier copy. Commit them; re-run after SDK upgrades.

```ts
// supabase/functions/assistant/index.ts
import { AIGateway } from "../_shared/ai-gateway/index.js";
const gateway = new AIGateway({ baseUrl: Deno.env.get("AI_GATEWAY_URL")!, apiKey: Deno.env.get("AI_GATEWAY_API_KEY")! });
```

The build has explicit `.js` imports and no Node-only imports, so Deno resolves it as is.

## Set up

```ts
import { AIGateway } from "@lifedaily/ai-gateway";

export const gateway = new AIGateway({
  baseUrl: process.env.AI_GATEWAY_URL!,      // http://localhost:8000 in development
  apiKey: process.env.AI_GATEWAY_API_KEY!,   // your app's key (lifeos or lcs)
});
```

When a person is signed in with Life Daily, act as them: their threads become private to them
and knowledge searches run as them (the gateway takes the user from the token).

```ts
const asPerson = gateway.asUser(lifeDailyAccessToken);
```

## Agents

```ts
// Run to the end
const run = await gateway.agents.invoke("general", { input: "Plan my week", org_id: "org_42" });
run.output;     // the reply
run.thread_id;  // pass it back to continue the conversation

// Stream (text, tool calls, plan updates, generated images)
for await (const event of gateway.agents.stream("general", { input: "Draw a fox", thread_id })) {
  if (event.type === "delta") write(event.content);
  if (event.type === "image") show(event.url);   // signed link, expires in 1 hour
}

// Or collect a stream
import { collect } from "@lifedaily/ai-gateway";
const result = await collect(gateway.agents.stream("general", { input: "Hi" }), onEvent);
result.text; result.images; result.thread_id; result.usage;
```

Event types: `delta`, `reasoning`, `tool` (call/result), `todos`, `image`, then `done` or
`error`. `collect()` throws `AIGatewayStreamError` on `error`.

### Files

```ts
import { filePart } from "@lifedaily/ai-gateway";

await gateway.agents.invoke("general", {
  input: [{ role: "user", content: [{ type: "text", text: "Summarise this" }, await filePart(pdfBlob)] }],
});
```

Images, PDFs, audio and text files, up to 10 MB each. The gateway keeps them in Supabase
Storage; image events carry a `path`, and `gateway.fileUrl(path)` returns a fresh link.

Per-run `instructions` (a persona, a tone, this screen's rules) are added to the agent's own;
they aren't stored in the thread, so send them on every run. `tags` label the run in usage
reports.

### Threads

```ts
const thread = await gateway.asUser(token).agents.thread("general", threadId);
thread.messages;   // [{ role, content, tool_calls, images: [{ url, path }], files }]
await gateway.asUser(token).agents.deleteThread("general", threadId);   // 204
```

Both honour the Life Daily token like runs: a person reaches only their own threads.

## Chat (no agent)

```ts
const reply = await gateway.chat({ messages: [{ role: "user", content: "Hello" }] });
const streamed = await collect(gateway.chatStream({ messages }));
```

`model` is any OpenRouter id (default `google/gemini-3.8-flash`); `gateway.models()` lists them
with their capabilities. Replies are capped at 8,192 output tokens unless you pass `max_tokens`. Gemini thinks before it
answers and that counts too: keep `max_tokens` at a few hundred or more, or replies come back empty.

Options: `web_search: true` grounds the answer in a live web search (costs extra);
`org_id`, `user_id` and `tags` attribute the call in usage reports (with a Life Daily token the
person's own id is recorded). `usage.cost` is what the call cost in USD, when known.

### JSON output

```ts
type Sorted = { bucket: "today" | "later" | "someday"; reason: string };

const { data } = await gateway.chatJson<Sorted>({
  messages: [{ role: "user", content: `Sort this inbox item: ${item.text}` }],
  name: "inbox_sort",
  schema: {
    type: "object",
    properties: { bucket: { enum: ["today", "later", "someday"] }, reason: { type: "string" } },
    required: ["bucket", "reason"],
    additionalProperties: false,
  },
  tags: ["inbox-sort"],
});
```

`chatJson` sends `response_format: { type: "json_schema", ... }` and returns the parsed `data`;
it throws `AIGatewayError` if no JSON came back (e.g. `max_tokens` too low). For any JSON object
without a schema, call `chat` with `response_format: { type: "json_object" }` and read `data`.

### Tools (your app runs them)

The gateway never runs chat tools: the reply carries `tool_calls`, your app runs them and sends
results back as `tool` messages. `runTools` does the loop; a tool without a handler stops it so
a person can approve it first:

```ts
import { toolResult } from "@lifedaily/ai-gateway";

const tools = [
  { name: "find_tasks", description: "Search the user's tasks", parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } },
  { name: "create_task", description: "Create a task", parameters: { type: "object", properties: { title: { type: "string" }, due: { type: "string" } }, required: ["title"] } },
];

const handlers = { find_tasks: ({ q }) => db.tasks.search(String(q)) };   // no create_task: needs approval

let run = await gateway.runTools({
  messages: [{ role: "user", content: "Add a dentist task for Friday" }],
  tools,
  handlers,
  maxSteps: 5,
});

if (run.stop_reason === "approval") {
  // Show run.pending_tool_calls to the person; on "yes" run them and continue.
  const results = await Promise.all(
    run.pending_tool_calls.map(async (call) => toolResult(call, await db.tasks.create(call.arguments))),
  );
  run = await gateway.runTools({ messages: [...run.messages, ...results], tools, handlers });
}
run.response.message.content;   // the final answer
```

Handler return values are sent as JSON (strings as they are); a handler that throws sends
`{"error": message}`. `stop_reason` is `done`, `approval` or `max_steps`; `steps` lists each
call and the tools it ran. `tool_choice` is `auto`, `none`, `required` or a tool name.

## Images

```ts
const { images } = await gateway.images.generate({
  prompt: "The same room at golden hour, wider",
  images: [await filePart(referencePng, "image/png")],   // optional references to edit or build on
  aspect_ratio: "16:9",                                  // 1:1 2:3 3:2 3:4 4:3 4:5 5:4 9:16 16:9 21:9
  n: 1,
  user_id: member.id, tags: ["cover"],
});
images[0].url;    // signed link (expires); images[0].path -> gateway.fileUrl(path)

// Processing on the gateway (needs its `processing` extra): pass a `file` or a media `path`.
const big = await gateway.images.upscale({ path: images[0].path!, scale: 4 });          // method: local | model | resample
const cut = await gateway.images.removeBackground({ path: images[0].path!, format: "webp" });
big.image.url; big.image.width;
```

## Embeddings

```ts
const { embeddings, dimensions } = await gateway.embeddings.create({ input: ["first text", "second"] });
```

Up to 256 texts per call, vectors in input order.

## Audio

```ts
const { text } = await gateway.audio.transcribe({
  file: await filePart(audioBlob, "audio/mpeg", "memo.mp3"),
  language: "en",                  // optional hint
  prompt: "Names: Kio, LifeOS",    // optional spelling help
  timestamps: true,                // speakers + [mm:ss] per paragraph
});

const speech = await gateway.audio.speech({ text: "Your week is planned." });   // voice, model, language optional
speech.url; speech.duration_seconds;   // stored audio file (signed link + path)

// Processing (gateway `processing` extra + ffmpeg): a `file` or a media `path`.
const a = await gateway.audio.analyze({ path: track.path });   // bpm, key_label, camelot, loudness_lufs
const master = await gateway.audio.transform({ path: track.path, pitch_semitones: 2, normalize_lufs: -14, format: "mp3" });

// Stems run as a job (gateway `stems` extra): vocals, drums, bass, other.
const stems = await gateway.jobs.wait(await gateway.audio.stems({ path: track.path, two_stems: "vocals" }));
stems.result!.stems;   // [{ name: "vocals", url, path }, { name: "no_vocals", ... }]
```

## Jobs, schedules and webhooks

Long work runs as a job: `create` answers at once with an id; poll it or get a webhook. Full
guide (webhook verification in Deno, idempotency, cancel): `docs/jobs.md` in the gateway repo.

```ts
const job = await gateway.jobs.create({
  kind: "crawl",                            // video, music, stems, crawl, call; gateway.jobs.kinds()
  input: { url: "https://example.com", max_pages: 5 },
  idempotency_key: `crawl:${siteId}`,       // same key -> same job; also makes the create retry-safe
  webhook_url: "https://<project>.supabase.co/functions/v1/gateway-webhook",   // optional
});
const done = await gateway.jobs.wait(job, {
  timeoutMs: 120_000,                       // throws AIGatewayJobError (reason "timeout"); the job keeps running
  onProgress: (j) => console.log(j.progress, j.progress_message),
});                                         // throws AIGatewayJobError on failed/cancelled (throwOnFailure: false to get it back)
done.result;                                // typed per kind: CrawlResult here
await gateway.jobs.cancel(job.id);
await gateway.jobs.list({ status: "running", limit: 20 });   // newest first; next_cursor -> cursor

await gateway.schedules.create({ name: "monday-digest", cron: "0 9 * * 1", timezone: "Europe/Lisbon",
  kind: "crawl", input: { url: "https://example.com/blog", max_pages: 10, ingest: true } });
// schedules.list / get / update(id, { enabled: false }) / delete / run(id)

// Webhook receiver: verify the raw body before trusting it.
import { verifyWebhook, type JobWebhookEvent } from "@lifedaily/ai-gateway";
const raw = await req.text();
if (!(await verifyWebhook(raw, req.headers.get("x-ai-gateway-signature"), secret))) return new Response(null, { status: 401 });
const event = JSON.parse(raw) as JobWebhookEvent;   // { id, kind, status, result | error }
```

## Video and music

```ts
const { models } = await gateway.video.models();       // resolutions, durations, tasks, prices per model
const job = await gateway.video.create({ prompt: "A paper boat on a rainy street", duration: 5,
  first_frame: { path: images[0].path! }, idempotency_key: `video:${draftId}` });   // -> Job<VideoResult>
const { videos } = await gateway.video.generate({ prompt: "..." }, { timeoutMs: 900_000 });   // create + wait

const clip = await gateway.music.generate({ prompt: "Warm lofi, 80 bpm", instrumental: true });   // sync, ~30 s
const song = await gateway.music.createJob({ prompt: "Indie pop", lyrics: "[Verse] ...", webhook_url });   // full songs
```

`MediaInput` (frames, references, audio) is exactly one of `path` (your media bucket), `file`
(inline) or `url` (public https).

## Web

```ts
const page = await gateway.web.fetch({ url: "https://example.com/post", format: "markdown" });
const found = await gateway.web.search({ query: "EU AI Act timeline", recency_days: 30, summarize: true });
const crawl = await gateway.web.crawl({ url: "https://docs.example.com", max_pages: 20, ingest: true });   // a job
```

## Phone calls

Needs a SIP trunk on the gateway (see `docs/phone-calls.md`). Only call people who opted in.

```ts
const { id } = await gateway.calls.create(
  { to: "+14155550123", instructions: "Ask the three onboarding questions...", consent_confirmed: true,
    recipient_timezone: "America/Los_Angeles", webhook_url },
  { idempotencyKey: `onboard:${userId}` },   // a retry never rings twice
);
const call = await gateway.calls.wait(id);    // or calls.get(id); outcomes like "voicemail" are returned
call.result?.transcript; call.result?.answers;
await gateway.calls.hangup(id);
```

Scheduled spoken reminders: `schedules.create({ kind: "call", input: <CallRequest>, cron, timezone })`.

## Models

```ts
const catalog = await gateway.models.list();   // or gateway.models()
catalog.aliases;                                // { "default-bot": "ollama/llama3.2" }: send the alias as `model`
catalog.models[0];   // { id, provider: "openrouter" | <self-hosted name>, supports_tools, supports_json_schema, supports_vision, supports_web_search }
```

## Usage

```ts
const report = await gateway.usage.report({ since: new Date(Date.now() - 7 * 864e5), group_by: "user" });
report.rows;               // [{ key, requests, errors, input_tokens, output_tokens, cost }]
report.spent_today_usd;    // against report.daily_budget_usd
```

`group_by`: `day`, `user`, `org`, `model`, `kind`, `tag`. Admin clients may pass `client`.

## Life Daily Account

Only for Life Daily ID's account pages (the `life-daily-id` key; any other key gets 403), always
as the signed-in person:

```ts
const person = gateway.asUser(accessToken);
await person.account.history();        // { conversations: 3 } across every app
await person.account.deleteHistory();  // { conversations: 3 } deleted, with their files
await person.account.deleteData();     // { deleted: true }: before deleting the account
```

## Knowledge base

Documents belong to your app, and optionally to one organization and one user. A search as
an organization and user sees the app-wide documents, that organization's and that user's.

```ts
const doc = await gateway.knowledge.add({ file, org_id: "org_42" });          // or { text, title }
await gateway.knowledge.get(doc.id);                                          // status: pending → ready
const hits = await gateway.knowledge.search({ query: "refund policy", org_id: "org_42", user_id: "u_7" });
await gateway.knowledge.replace(doc.id, newFile);
await gateway.knowledge.delete(doc.id);
```

Agents search it themselves (`search_knowledge`) when you pass `org_id` / `user_id` on a run.

## Voice

```ts
const call = await gateway.voice.session({
  agent: "general",
  thread_id,
  org_id,
  instructions: "You are Lia, the Life OS coach. Keep answers short.", // optional, max 8000 chars
  tags: ["life-os:voice"],
});
// Give call.url and call.token to the browser and join with LiveKit's client SDK.
```

As on agent runs, `instructions` apply to every model call of the call and are not stored in the
thread, and the call's usage is reported under its `user_id`, `org_id` and `tags`. Calls end on
their own after 10 minutes.

## Errors and retries

Every failure throws `AIGatewayError` with `status` (0 = unreachable), `body`, `isAuthError`,
`isRetryable`, `isBudgetExceeded` and `retryAfter` (seconds). Reads, deletes, knowledge searches,
embeddings, usage reports, voice tokens, `web.fetch`, `audio.analyze`, job cancels and schedule
updates are retried (2 times by default, `maxRetries`); agent runs, chats, images, audio, music,
`web.search` and uploads never are, so nothing runs (or bills) twice. Creating a job, video or
phone call is retried only with an idempotency key. Waiting helpers throw `AIGatewayJobError`
(`reason`: failed, cancelled, timeout; `job`: the last state seen).

A 429 with `isBudgetExceeded` means your app spent its daily AI budget; it lasts until midnight
UTC and is never retried. Show a "back tomorrow" state. Other 429s are ordinary rate limits.
`timeoutMs` (default 120 s) applies per attempt; for streams only until the response starts.
Every call also takes `{ signal }` to cancel it.

## Develop

```bash
pnpm build      # dist/
pnpm test       # unit tests (no network)
pnpm vendor <dir>   # build + copy a pinned copy (Edge Functions)
AI_GATEWAY_URL=http://localhost:8000 AI_GATEWAY_API_KEY=... pnpm smoke   # live, a few cents
```

Types mirror `ai_gateway/schemas.py`; change both together and note it in `CHANGELOG.md`.
