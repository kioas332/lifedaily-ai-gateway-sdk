// End-to-end check against a running gateway, kept cheap: Gemini Flash, short replies,
// one knowledge document (deleted afterwards), a voice token (no call is placed), one
// embedding and one short spoken sentence. Images cost ~7 cents: only with SMOKE_IMAGES=1.
//   AI_GATEWAY_URL=http://localhost:8000 AI_GATEWAY_API_KEY=... pnpm smoke
//
// Optional steps, all off by default (each needs the gateway feature it names):
//   SMOKE_JOBS=1        job kinds, a 1-page crawl job (waited for), a disabled schedule (deleted)
//   SMOKE_WEB=1         web.fetch of example.com (free) and web.search (a model call, cents)
//   SMOKE_PROCESSING=1  audio.analyze of the spoken sentence (needs `--extra processing` + ffmpeg)
//   SMOKE_MUSIC=1       one ~30 s clip (paid)
//   SMOKE_VIDEO=1       one short video, waited for (paid: dollars, minutes)
//   SMOKE_CALL_TO=+1... rings that number (it must be yours and opted in; needs a SIP trunk)
import { AIGateway, collect, filePart } from "../dist/index.js";

const MODEL = "google/gemini-3.8-flash";
const gw = new AIGateway({
  baseUrl: process.env.AI_GATEWAY_URL ?? "http://localhost:8000",
  apiKey: process.env.AI_GATEWAY_API_KEY ?? process.env.AI_GATEWAY_KEY ?? "",
});
const step = (name, value) => console.log(`✓ ${name}`, value ?? "");

step("health", await gw.health());
const models = await gw.models();
step("models", `${models.models.length} models, default ${models.default_model}`);
step("agents", (await gw.agents.list()).map((a) => a.name).join(", "));

const chat = await gw.chat({ model: MODEL, max_tokens: 400, messages: [{ role: "user", content: "Reply with exactly: pong" }] });
step("chat", chat.message.content);

const streamed = await collect(gw.chatStream({ model: MODEL, max_tokens: 400, messages: [{ role: "user", content: "Count 1 to 3." }] }));
step("chat stream", streamed.text.trim());

const first = await gw.agents.invoke("general", { model: MODEL, input: "My codename is Bluebird. Just say OK." });
const second = await collect(
  gw.agents.stream("general", { model: MODEL, input: "What's my codename? One word.", thread_id: first.thread_id }),
);
step("agent thread memory", second.text.trim());

const note = await filePart(new TextEncoder().encode("The meeting room is called Saturn."), "text/plain", "note.txt");
const withFile = await gw.agents.invoke("general", {
  model: MODEL,
  input: [{ role: "user", content: [{ type: "text", text: "What is the meeting room called? One word." }, note] }],
});
step("agent with a file", withFile.output.trim());

const doc = await gw.knowledge.add({ title: "SDK smoke", text: "The office cat is named Pixel.", org_id: "smoke-org" });
let detail = await gw.knowledge.get(doc.id);
for (let i = 0; i < 30 && !["ready", "failed"].includes(detail.status); i++) {
  await new Promise((r) => setTimeout(r, 1000));
  detail = await gw.knowledge.get(doc.id);
}
const hits = await gw.knowledge.search({ query: "what is the cat called?", org_id: "smoke-org", top_k: 1 });
step("knowledge", `${detail.status}; top hit: ${hits.results[0]?.content ?? "none"}`);
await gw.knowledge.delete(doc.id);

const sorted = await gw.chatJson({
  model: MODEL,
  max_tokens: 600,
  tags: ["smoke"],
  messages: [{ role: "user", content: "Rate priority: 'Invoice overdue' and 'Lunch?'" }],
  name: "verdicts",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { text: { type: "string" }, priority: { type: "string", enum: ["High", "Low"] } },
          required: ["text", "priority"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
});
step("json output", sorted.data.items.map((i) => `${i.text}=${i.priority}`).join(", "));

const tasks = [];
const tooled = await gw.runTools({
  model: MODEL,
  max_tokens: 400,
  tags: ["smoke"],
  messages: [{ role: "user", content: "Add a task: call the dentist." }],
  tools: [{ name: "create_task", description: "Create a task", parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } }],
  handlers: { create_task: async ({ title }) => (tasks.push(title), { ok: true }) },
});
step("tool loop", `${tasks.join(", ")} -> ${tooled.response.message.content.trim().slice(0, 60)}`);

const thread = await gw.agents.thread("general", first.thread_id);
step("thread transcript", `${thread.messages.length} messages`);
await gw.agents.deleteThread("general", first.thread_id);
await gw.agents.deleteThread("general", withFile.thread_id);

const vectors = await gw.embeddings.create({ input: "hello", tags: ["smoke"] });
step("embeddings", `${vectors.dimensions} dimensions`);

const speech = await gw.audio.speech({ text: "Hello from the gateway." }).catch((e) => e);
step("speech", speech instanceof Error ? `skipped (${speech.message})` : `${speech.duration_seconds.toFixed(1)} s`);

if (process.env.SMOKE_IMAGES === "1") {
  const img = await gw.images.generate({ prompt: "A small red circle on white", aspect_ratio: "1:1", tags: ["smoke"] });
  step("image", img.images[0]?.path ?? img.images[0]?.url.slice(0, 40));
}

const on = (flag) => process.env[flag] === "1";
const skip = (e) => `skipped (${e.message})`;

if (on("SMOKE_JOBS")) {
  const kinds = await gw.jobs.kinds();
  step("job kinds", kinds.kinds.map((k) => k.kind).join(", "));
  const crawl = await gw.web.crawl({ url: "https://example.com", max_pages: 1, max_depth: 0, tags: ["smoke"] });
  const crawled = await gw.jobs.wait(crawl, { timeoutMs: 120_000 }).catch((e) => e);
  step("crawl job", crawled instanceof Error ? skip(crawled) : `${crawled.result.pages.length} page(s)`);
  const schedule = await gw.schedules
    .create({ name: `smoke-${Date.now()}`, cron: "0 9 * * 1", kind: "crawl", input: { url: "https://example.com", max_pages: 1 }, enabled: false })
    .catch((e) => e);
  if (schedule instanceof Error) step("schedule", skip(schedule));
  else {
    await gw.schedules.delete(schedule.id);
    step("schedule", "created disabled and deleted");
  }
}

if (on("SMOKE_WEB")) {
  const page = await gw.web.fetch({ url: "https://example.com", max_chars: 500 }).catch((e) => e);
  step("web fetch", page instanceof Error ? skip(page) : page.title);
  const found = await gw.web.search({ query: "LiveKit SIP", max_results: 2, tags: ["smoke"] }).catch((e) => e);
  step("web search", found instanceof Error ? skip(found) : `${found.results.length} results`);
}

if (on("SMOKE_PROCESSING") && !(speech instanceof Error) && speech.path) {
  const analysis = await gw.audio.analyze({ path: speech.path, tags: ["smoke"] }).catch((e) => e);
  step("audio analyze", analysis instanceof Error ? skip(analysis) : `${analysis.loudness_lufs} LUFS`);
}

if (on("SMOKE_MUSIC")) {
  const track = await gw.music.generate({ prompt: "Ten seconds of calm piano", instrumental: true, tags: ["smoke"] }).catch((e) => e);
  step("music", track instanceof Error ? skip(track) : track.tracks[0]?.path);
}

if (on("SMOKE_VIDEO")) {
  const video = await gw.video
    .generate({ prompt: "A red ball rolling on a white table", duration: 4, tags: ["smoke"] }, { timeoutMs: 600_000 })
    .catch((e) => e);
  step("video", video instanceof Error ? skip(video) : video.videos[0]?.path);
}

if (process.env.SMOKE_CALL_TO) {
  const call = await gw.calls
    .create(
      { to: process.env.SMOKE_CALL_TO, instructions: "Say this is a gateway test call, then hang up.", max_duration_seconds: 60, consent_confirmed: true },
      { idempotencyKey: `smoke-${Date.now()}` },
    )
    .catch((e) => e);
  const ended = call instanceof Error ? call : await gw.calls.wait(call.id, { timeoutMs: 180_000 }).catch((e) => e);
  step("phone call", ended instanceof Error ? skip(ended) : ended.status);
}

const report = await gw.usage.report({ group_by: "kind" }).catch((e) => e);
step("usage", report instanceof Error ? `skipped (${report.message})` : report.rows.map((r) => `${r.key}:${r.requests}`).join(", "));

const voice = await gw.voice.session({ org_id: "smoke-org" }).catch((e) => e);
step("voice token", voice instanceof Error ? `skipped (${voice.message})` : `room ${voice.room}`);

console.log("\nAll good.");
