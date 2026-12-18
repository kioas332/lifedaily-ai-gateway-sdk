import assert from "node:assert/strict";
import { test } from "node:test";

import { AIGateway, AIGatewayError, AIGatewayStreamError, collect, filePart } from "../dist/index.js";

/** A fetch that records calls and answers from a queue of responses (or errors). */
function fakeFetch(...answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url, init) : next.clone();
  };
  fn.calls = calls;
  return fn;
}
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const sse = (text, chunkSize = 7) =>
  new Response(
    new ReadableStream({
      start(c) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += chunkSize) c.enqueue(bytes.slice(i, i + chunkSize));
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const gw = (fetch, extra = {}) => new AIGateway({ baseUrl: "http://gw/", apiKey: "lg_test", fetch, ...extra });

test("sends the key, the SDK version and JSON", async () => {
  const fetch = fakeFetch(json({ agent: "general", output: "hi", thread_id: "t" }));
  const out = await gw(fetch).agents.invoke("general", { input: "hello", org_id: "o1" });
  assert.equal(out.output, "hi");
  const { url, init } = fetch.calls[0];
  assert.equal(url, "http://gw/v1/agents/general/invoke");
  assert.equal(init.headers.Authorization, "Bearer lg_test");
  assert.match(init.headers["X-AI-Gateway-SDK"], /^typescript\//);
  assert.deepEqual(JSON.parse(init.body), { input: "hello", org_id: "o1" });
  assert.equal(init.headers["X-Life-Daily-Token"], undefined);
});

test("asUser adds the Life Daily token", async () => {
  const fetch = fakeFetch(json({ results: [] }));
  await gw(fetch).asUser("ld_token").knowledge.search({ query: "q" });
  assert.equal(fetch.calls[0].init.headers["X-Life-Daily-Token"], "ld_token");
});

test("errors carry status, detail and helpers", async () => {
  const fetch = fakeFetch(json({ detail: "Invalid API key" }, 401));
  const err = await gw(fetch).models().catch((e) => e);
  assert.ok(err instanceof AIGatewayError);
  assert.equal(err.status, 401);
  assert.equal(err.isAuthError, true);
  assert.equal(err.isRetryable, false);
  assert.match(err.message, /Invalid API key/);
  assert.equal(fetch.calls.length, 1);
});

test("privacy refusals say why", async () => {
  const detail = "This person turned AI off for this app.";
  const fetch = fakeFetch(json({ detail }, 403, { "x-life-daily-reason": "app_blocked" }));
  const user = gw(fetch).asUser("ld_token");
  const err = await user.agents.invoke("general", { input: "hi" }).catch((e) => e);
  assert.equal(err.status, 403);
  assert.equal(err.privacyReason, "app_blocked");
  assert.match(err.message, /turned AI off/);
  // Streams are refused before they start, with the same error.
  const streamErr = await collect(user.agents.stream("general", { input: "hi" })).catch((e) => e);
  assert.equal(streamErr.privacyReason, "app_blocked");
  const other = await gw(fakeFetch(json({ detail: "nope" }, 403))).models().catch((e) => e);
  assert.equal(other.privacyReason, undefined);
});

test("safe calls retry on 503 and network errors", async () => {
  const fetch = fakeFetch(
    json({ detail: "busy" }, 503, { "retry-after": "0" }),
    new TypeError("fetch failed"),
    json({ status: "ok" }),
  );
  assert.deepEqual(await gw(fetch).health(), { status: "ok" });
  assert.equal(fetch.calls.length, 3);
});

test("runs and chats are never retried", async () => {
  const fetch = fakeFetch(json({ detail: "Agent run failed" }, 502));
  await assert.rejects(gw(fetch).agents.invoke("general", { input: "x" }), /502/);
  await assert.rejects(gw(fetch).chat({ messages: [] }), /502/);
  assert.equal(fetch.calls.length, 2);
});

test("unreachable gateway is status 0 after retries", async () => {
  const fetch = fakeFetch(new TypeError("fetch failed"));
  const err = await gw(fetch, { maxRetries: 1 }).models().catch((e) => e);
  assert.equal(err.status, 0);
  assert.equal(err.isRetryable, true);
  assert.equal(fetch.calls.length, 2);
});

test("timeouts abort the request", async () => {
  const hang = (_url, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const err = await gw(fakeFetch(hang), { timeoutMs: 20, maxRetries: 0 }).models().catch((e) => e);
  assert.equal(err.status, 0);
  assert.match(err.message, /timed out/);
});

test("streams parse events split across chunks, and collect() gathers them", async () => {
  const body =
    'event: delta\ndata: {"content":"Hel"}\n\n' +
    ": keep-alive\n\n" +
    'event: tool\ndata: {"name":"search_knowledge","phase":"call","id":"1","input":{"query":"x"}}\n\n' +
    'event: image\ndata: {"url":"https://s/x.png","media_type":"image/png","path":"lifeos/a/t/x.png"}\n\n' +
    'event: delta\r\ndata: {"content":"lo"}\r\n\r\n' +
    'event: done\ndata: {"model":"m","thread_id":"t1","usage":{"input_tokens":1,"output_tokens":2,"total_tokens":3}}\n\n';
  const fetch = fakeFetch(() => sse(body));
  const seen = [];
  const run = await collect(gw(fetch).agents.stream("general", { input: "hi" }), (e) => seen.push(e.type));
  assert.equal(run.text, "Hello");
  assert.equal(run.thread_id, "t1");
  assert.equal(run.images[0].path, "lifeos/a/t/x.png");
  assert.equal(run.tools[0].name, "search_knowledge");
  assert.deepEqual(seen, ["delta", "tool", "image", "delta", "done"]);
  assert.equal(fetch.calls[0].init.headers.Accept, "text/event-stream");
});

test("collect() throws on an error event", async () => {
  const fetch = fakeFetch(() => sse('event: error\ndata: {"message":"Agent run failed"}\n\n'));
  await assert.rejects(collect(gw(fetch).agents.stream("general", { input: "x" })), AIGatewayStreamError);
});

test("knowledge uploads are multipart without a JSON content type", async () => {
  const fetch = fakeFetch(json({ id: "d1", status: "pending" }, 202));
  await gw(fetch).knowledge.add({ text: "hello", title: "Note", org_id: "acme", metadata: { a: 1 } });
  const { init } = fetch.calls[0];
  assert.ok(init.body instanceof FormData);
  assert.equal(init.headers["Content-Type"], undefined);
  assert.equal(init.body.get("org_id"), "acme");
  assert.equal(init.body.get("metadata"), '{"a":1}');
});

test("query strings skip empty values", async () => {
  const fetch = fakeFetch(json({ documents: [], total: 0 }));
  await gw(fetch).knowledge.list({ org_id: "acme", user_id: undefined, stale: true, q: "" });
  assert.equal(fetch.calls[0].url, "http://gw/v1/knowledge/documents?org_id=acme&stale=true");
});

test("filePart encodes bytes and blobs", async () => {
  const part = await filePart(new TextEncoder().encode("hello"), "text/plain", "a.txt");
  assert.deepEqual(part, { type: "file", media_type: "text/plain", data: "aGVsbG8=", filename: "a.txt" });
  const blob = await filePart(new Blob(["hi"], { type: "text/plain" }));
  assert.equal(blob.media_type, "text/plain");
  assert.equal(blob.data, "aGk=");
});

test("refuses to run in a browser unless told to", () => {
  globalThis.window = {};
  globalThis.document = {};
  try {
    assert.throws(() => gw(fakeFetch(json({}))), /refusing to run in a browser/);
    assert.ok(gw(fakeFetch(json({})), { dangerouslyAllowBrowser: true }));
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});
