import assert from "node:assert/strict";
import { test } from "node:test";

import { AIGateway, AIGatewayError, collect, toolResult } from "../dist/index.js";

function fakeFetch(...answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url, init) : next.clone();
  };
  fn.calls = calls;
  return fn;
}
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const gw = (fetch, extra = {}) => new AIGateway({ baseUrl: "http://gw", apiKey: "lg_test", fetch, ...extra });
const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, cost: 0.0001 };
const reply = (message, extra = {}) => json({ model: "m", message, finish_reason: "stop", usage, images: [], ...extra });

test("runTools runs handlers, sends results and stops when the model answers", async () => {
  const fetch = fakeFetch(
    reply({ role: "assistant", content: "", tool_calls: [{ id: "c1", name: "weather", arguments: { city: "Oslo" } }] }),
    reply({ role: "assistant", content: "It's 3 degrees in Oslo." }),
  );
  const seen = [];
  const out = await gw(fetch).runTools({
    messages: [{ role: "user", content: "Weather in Oslo?" }],
    tools: [{ name: "weather", parameters: { type: "object", properties: { city: { type: "string" } } } }],
    tags: ["test"],
    handlers: { weather: async ({ city }) => ({ city, temp: 3 }) },
    onStep: (s) => seen.push(s.results.length),
  });
  assert.equal(out.stop_reason, "done");
  assert.equal(out.response.message.content, "It's 3 degrees in Oslo.");
  assert.equal(out.steps.length, 2);
  assert.deepEqual(seen, [1, 0]);
  assert.deepEqual(out.pending_tool_calls, []);
  const second = fetch.calls[1].body;
  assert.equal(fetch.calls[1].url, "http://gw/v1/chat");
  assert.deepEqual(second.tags, ["test"]);
  assert.equal(second.handlers, undefined);
  assert.equal(second.tools[0].name, "weather");
  assert.equal(second.messages.length, 3);
  assert.equal(second.messages[1].tool_calls[0].id, "c1");
  assert.deepEqual(second.messages[2], { role: "tool", tool_call_id: "c1", content: '{"city":"Oslo","temp":3}' });
  assert.equal(out.messages.length, 4);
});

test("runTools stops for approval on a tool without a handler, then resumes", async () => {
  const calls = [
    { id: "a", name: "lookup", arguments: { q: "x" } },
    { id: "b", name: "send_email", arguments: { to: "pat" } },
  ];
  const fetch = fakeFetch(
    reply({ role: "assistant", content: "", tool_calls: calls }),
    reply({ role: "assistant", content: "Sent." }),
  );
  const client = gw(fetch);
  const handlers = { lookup: () => "found", failing: () => { throw new Error("x"); } };
  const first = await client.runTools({ messages: [{ role: "user", content: "Email pat" }], handlers });
  assert.equal(first.stop_reason, "approval");
  assert.deepEqual(first.pending_tool_calls.map((c) => c.name), ["send_email"]);
  assert.equal(first.steps[0].results[0].content, "found");
  assert.equal(fetch.calls.length, 1);
  // The person approves: answer the pending call and continue.
  const messages = [...first.messages, toolResult(first.pending_tool_calls[0], { sent: true })];
  const second = await client.runTools({ messages, handlers });
  assert.equal(second.stop_reason, "done");
  const sent = fetch.calls[1].body.messages;
  assert.deepEqual(sent.slice(-2), [
    { role: "tool", tool_call_id: "a", content: "found" },
    { role: "tool", tool_call_id: "b", content: '{"sent":true}' },
  ]);
});

test("runTools reports handler errors to the model and honours maxSteps", async () => {
  const looping = reply({ role: "assistant", content: "", tool_calls: [{ id: "c", name: "boom", arguments: {} }] });
  const fetch = fakeFetch(looping);
  const out = await gw(fetch).runTools({
    messages: [{ role: "user", content: "go" }],
    handlers: { boom: () => { throw new Error("disk full"); } },
    maxSteps: 2,
  });
  assert.equal(out.stop_reason, "max_steps");
  assert.equal(fetch.calls.length, 2);
  assert.equal(out.steps[0].results[0].error, true);
  assert.equal(fetch.calls[1].body.messages[2].content, '{"error":"disk full"}');
  assert.equal(out.pending_tool_calls[0].name, "boom");
});

test("chatJson sends a json_schema response format and returns data", async () => {
  const fetch = fakeFetch(reply({ role: "assistant", content: '{"bucket":"later"}' }, { data: { bucket: "later" } }));
  const schema = { type: "object", properties: { bucket: { type: "string" } }, required: ["bucket"] };
  const { data, response } = await gw(fetch).chatJson({
    messages: [{ role: "user", content: "Sort: dentist" }],
    schema,
    name: "inbox_sort",
    user_id: "u1",
  });
  assert.deepEqual(data, { bucket: "later" });
  assert.equal(response.model, "m");
  const body = fetch.calls[0].body;
  assert.deepEqual(body.response_format, { type: "json_schema", name: "inbox_sort", json_schema: schema, strict: true });
  assert.equal(body.schema, undefined);
  assert.equal(body.user_id, "u1");
});

test("chatJson falls back to the reply text, and throws without JSON", async () => {
  const fenced = fakeFetch(reply({ role: "assistant", content: '```json\n{"a":1}\n```' }));
  assert.deepEqual((await gw(fenced).chatJson({ messages: [{ role: "user", content: "x" }], schema: {} })).data, { a: 1 });
  const empty = fakeFetch(reply({ role: "assistant", content: "" }, { finish_reason: "length", data: null }));
  const err = await gw(empty).chatJson({ messages: [{ role: "user", content: "x" }], schema: {} }).catch((e) => e);
  assert.ok(err instanceof AIGatewayError);
  assert.match(err.message, /no JSON data.*length/);
});

test("a spent daily budget (429) is never retried", async () => {
  const detail = "This app reached its daily AI budget ($25.00). It resets at midnight UTC.";
  const fetch = fakeFetch(json({ detail }, 429, { "retry-after": "3600" }));
  const err = await gw(fetch).embeddings.create({ input: "hi" }).catch((e) => e);
  assert.equal(fetch.calls.length, 1);
  assert.equal(err.status, 429);
  assert.equal(err.isBudgetExceeded, true);
  assert.equal(err.isRetryable, false);
  assert.equal(err.retryAfter, 3600);
});

test("an ordinary 429 on a safe call is still retried", async () => {
  const fetch = fakeFetch(json({ detail: "Too many requests" }, 429, { "retry-after": "0" }), json({ model: "e", dimensions: 2, embeddings: [[0, 1]], usage }));
  const out = await gw(fetch).embeddings.create({ input: "hi" });
  assert.equal(out.dimensions, 2);
  assert.equal(fetch.calls.length, 2);
  const err = await gw(fakeFetch(json({ detail: "Too many requests" }, 429))).images.generate({ prompt: "x" }).catch((e) => e);
  assert.equal(err.isBudgetExceeded, false);
  assert.equal(err.isRetryable, true);
});

test("thread get and delete use the agent's thread path", async () => {
  const thread = { agent: "general", thread_id: "t 1", messages: [], todos: [] };
  const fetch = fakeFetch(json(thread), new Response(null, { status: 204 }));
  const user = gw(fetch).asUser("ld");
  assert.deepEqual(await user.agents.thread("general", "t 1"), thread);
  assert.equal(await user.agents.deleteThread("general", "t 1"), undefined);
  assert.equal(fetch.calls[0].url, "http://gw/v1/agents/general/threads/t%201");
  assert.equal(fetch.calls[0].init.method, "GET");
  assert.equal(fetch.calls[1].url, "http://gw/v1/agents/general/threads/t%201");
  assert.equal(fetch.calls[1].init.method, "DELETE");
  assert.equal(fetch.calls[1].init.headers["X-Life-Daily-Token"], "ld");
});

test("agent runs send instructions and tags", async () => {
  const fetch = fakeFetch(json({ agent: "general", output: "ok", thread_id: "t" }));
  await gw(fetch).agents.invoke("general", { input: "hi", instructions: "Be brief.", tags: ["assistant"] });
  assert.deepEqual(fetch.calls[0].body, { input: "hi", instructions: "Be brief.", tags: ["assistant"] });
});

test("images, embeddings, audio and usage send the documented shapes", async () => {
  const ref = { type: "file", media_type: "image/png", data: "aGk=" };
  const fetch = fakeFetch(
    json({ model: "img", images: [{ url: "https://s/x.png", media_type: "image/png", path: "p" }], text: "", usage }),
    json({ model: "emb", dimensions: 3, embeddings: [[1, 2, 3], [4, 5, 6]], usage }),
    json({ model: "stt", text: "hello", usage }),
    json({ model: "tts", voice: "v", url: "https://s/a.mp3", media_type: "audio/mpeg", path: "a", duration_seconds: 1.2, characters: 5 }),
    json({ client: "lcs", since: "a", until: "b", group_by: "user", rows: [], total: {}, daily_budget_usd: 25, spent_today_usd: 1 }),
  );
  const g = gw(fetch);
  await g.images.generate({ prompt: "Same scene, at night", images: [ref], aspect_ratio: "16:9", n: 2, user_id: "m1", tags: ["cover"] });
  await g.embeddings.create({ input: ["a", "b"], org_id: "o" });
  await g.audio.transcribe({ file: { ...ref, media_type: "audio/mpeg" }, language: "en", timestamps: true });
  await g.audio.speech({ text: "Hello", voice: "v" });
  const report = await g.usage.report({ since: new Date("2026-12-01T00:00:00Z"), until: "2026-12-18T00:00:00Z", group_by: "user" });
  assert.equal(report.daily_budget_usd, 25);
  const [img, emb, stt, tts, use] = fetch.calls;
  assert.equal(img.url, "http://gw/v1/images");
  assert.deepEqual(img.body, { prompt: "Same scene, at night", images: [ref], aspect_ratio: "16:9", n: 2, user_id: "m1", tags: ["cover"] });
  assert.equal(emb.url, "http://gw/v1/embeddings");
  assert.deepEqual(emb.body, { input: ["a", "b"], org_id: "o" });
  assert.equal(stt.url, "http://gw/v1/audio/transcriptions");
  assert.equal(stt.body.file.media_type, "audio/mpeg");
  assert.equal(stt.body.timestamps, true);
  assert.equal(tts.url, "http://gw/v1/audio/speech");
  assert.deepEqual(tts.body, { text: "Hello", voice: "v" });
  assert.equal(use.init.method, "GET");
  assert.equal(
    use.url,
    "http://gw/v1/usage?since=2026-12-01T00%3A00%3A00.000Z&until=2026-12-18T00%3A00%3A00Z&group_by=user",
  );
});

test("images and audio are never retried; embeddings, threads and usage are", async () => {
  const fail = () => json({ detail: "upstream" }, 502);
  for (const call of [
    (g) => g.images.generate({ prompt: "x" }),
    (g) => g.audio.transcribe({ file: { type: "file", media_type: "audio/mpeg", data: "" } }),
    (g) => g.audio.speech({ text: "x" }),
  ]) {
    const fetch = fakeFetch(fail);
    await assert.rejects(call(gw(fetch)), /502/);
    assert.equal(fetch.calls.length, 1);
  }
  for (const call of [
    (g) => g.embeddings.create({ input: "x" }),
    (g) => g.agents.thread("general", "t"),
    (g) => g.usage.report(),
  ]) {
    const fetch = fakeFetch(fail);
    await assert.rejects(call(gw(fetch, { maxRetries: 1 })), /502/);
    assert.equal(fetch.calls.length, 2);
  }
});

test("chat streams collect finish_reason, tool_calls and data from done", async () => {
  const body =
    'event: done\ndata: {"model":"m","thread_id":null,"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2,"cost":0.01},' +
    '"finish_reason":"tool_calls","tool_calls":[{"id":"c","name":"t","arguments":{}}],"data":null}\n\n';
  const fetch = fakeFetch(() => new Response(body, { headers: { "content-type": "text/event-stream" } }));
  const run = await collect(gw(fetch).chatStream({ messages: [{ role: "user", content: "x" }], tools: [{ name: "t" }], tool_choice: "required" }));
  assert.equal(run.finish_reason, "tool_calls");
  assert.equal(run.tool_calls[0].id, "c");
  assert.equal(run.usage.cost, 0.01);
  assert.equal(fetch.calls[0].body.tool_choice, "required");
});

test("account calls send the person's token to /v1/account and retry", async () => {
  const fetch = fakeFetch(
    json({ conversations: 3 }),
    json({ detail: "busy" }, 503),
    json({ conversations: 3 }),
    json({ deleted: true }),
  );
  const person = gw(fetch, { maxRetries: 1 }).asUser("ld");
  assert.deepEqual(await person.account.history(), { conversations: 3 });
  assert.deepEqual(await person.account.deleteHistory(), { conversations: 3 });
  assert.deepEqual(await person.account.deleteData(), { deleted: true });
  assert.deepEqual(
    fetch.calls.map((c) => `${c.init.method} ${c.url}`),
    [
      "GET http://gw/v1/account/history",
      "DELETE http://gw/v1/account/history",
      "DELETE http://gw/v1/account/history",
      "DELETE http://gw/v1/account/data",
    ],
  );
  assert.ok(fetch.calls.every((c) => c.init.headers["X-Life-Daily-Token"] === "ld"));
});

test("account calls without a person's token are refused before sending", async () => {
  const fetch = fakeFetch(json({ conversations: 0 }));
  await assert.rejects(gw(fetch).account.history(), /asUser/);
  assert.equal(fetch.calls.length, 0);
});

test("account calls with another app's key surface the gateway's 403", async () => {
  const fetch = fakeFetch(json({ detail: "Only Life Daily Account can do this." }, 403));
  await assert.rejects(gw(fetch).asUser("ld").account.deleteData(), (e) => e instanceof AIGatewayError && e.status === 403);
});
