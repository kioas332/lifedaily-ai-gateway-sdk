import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { AIGateway, AIGatewayJobError, signWebhook, verifyWebhook } from "../dist/index.js";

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
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const gw = (fetch) => new AIGateway({ baseUrl: "http://gw", apiKey: "lg_test", fetch, maxRetries: 1 });
const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost: 0.5 };
const job = (extra = {}) => ({
  id: "j1",
  client: "lcs",
  kind: "video",
  status: "queued",
  input: {},
  result: null,
  error: null,
  progress: 0,
  progress_message: null,
  tags: [],
  run_at: "2026-12-18T00:00:00Z",
  created_at: "2026-12-18T00:00:00Z",
  ...extra,
});
const fast = { intervalMs: 1, maxIntervalMs: 2 };

test("jobs.create sends the job, converts run_at and retries only with an idempotency key", async () => {
  const fetch = fakeFetch(new Error("down"), json(job(), 202));
  const created = await gw(fetch).jobs.create({
    kind: "crawl",
    input: { url: "https://example.com" },
    run_at: new Date("2027-01-01T09:00:00Z"),
    idempotency_key: "k1",
    tags: ["t"],
  });
  assert.equal(created.id, "j1");
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[1].url, "http://gw/v1/jobs");
  assert.deepEqual(fetch.calls[1].body, {
    kind: "crawl",
    input: { url: "https://example.com" },
    run_at: "2027-01-01T09:00:00.000Z",
    idempotency_key: "k1",
    tags: ["t"],
  });

  const noKey = fakeFetch(new Error("down"));
  await assert.rejects(gw(noKey).jobs.create({ kind: "crawl", input: {} }), /unreachable/);
  assert.equal(noKey.calls.length, 1);
});

test("jobs.list, get, cancel and kinds hit the right routes", async () => {
  const fetch = fakeFetch(json({ jobs: [], next_cursor: null }), json(job()), json(job({ status: "cancelled" })), json({ kinds: [] }));
  const client = gw(fetch);
  await client.jobs.list({ status: "running", kind: "video", limit: 10 });
  await client.jobs.get("j/1");
  await client.jobs.cancel("j1");
  await client.jobs.kinds();
  assert.deepEqual(
    fetch.calls.map((c) => `${c.init.method} ${c.url}`),
    [
      "GET http://gw/v1/jobs?status=running&kind=video&limit=10",
      "GET http://gw/v1/jobs/j%2F1",
      "POST http://gw/v1/jobs/j1/cancel",
      "GET http://gw/v1/jobs/kinds",
    ],
  );
});

test("jobs.wait polls until the job ends and reports progress", async () => {
  const fetch = fakeFetch(
    json(job({ status: "running", progress: 0.3, progress_message: "Rendering" })),
    json(job({ status: "running", progress: 0.8 })),
    json(job({ status: "succeeded", progress: 1, result: { videos: [] } })),
  );
  const seen = [];
  const done = await gw(fetch).jobs.wait(job(), { ...fast, onProgress: (j) => seen.push(j.progress) });
  assert.equal(done.status, "succeeded");
  assert.deepEqual(done.result, { videos: [] });
  assert.deepEqual(seen, [0.3, 0.8, 1]);
  assert.equal(fetch.calls.length, 3);
});

test("jobs.wait throws on failure unless asked not to, and on timeout", async () => {
  const failed = json(job({ status: "failed", error: "Model refused" }));
  const err = await gw(fakeFetch(failed)).jobs.wait("j1", fast).catch((e) => e);
  assert.ok(err instanceof AIGatewayJobError);
  assert.equal(err.reason, "failed");
  assert.equal(err.job.error, "Model refused");
  assert.match(err.message, /Model refused/);
  assert.equal(err.isRetryable, false);

  const returned = await gw(fakeFetch(failed)).jobs.wait("j1", { ...fast, throwOnFailure: false });
  assert.equal(returned.status, "failed");

  const timeout = await gw(fakeFetch(json(job({ status: "running" }))))
    .jobs.wait("j1", { ...fast, timeoutMs: 15 })
    .catch((e) => e);
  assert.ok(timeout instanceof AIGatewayJobError);
  assert.equal(timeout.reason, "timeout");
  assert.equal(timeout.job.status, "running");
});

test("jobs.wait stops when the signal aborts", async () => {
  const controller = new AbortController();
  const fetch = fakeFetch(json(job({ status: "running" })));
  const waiting = gw(fetch).jobs.wait("j1", { intervalMs: 10_000, signal: controller.signal });
  setTimeout(() => controller.abort(new Error("stop")), 5);
  await assert.rejects(waiting, /stop/);
});

test("video.generate creates the job, waits and returns the result", async () => {
  const result = { videos: [{ url: "https://x/v.mp4", path: "lcs/v.mp4", media_type: "video/mp4" }], model: "m", usage };
  const fetch = fakeFetch(json(job(), 202), json(job({ status: "running" })), json(job({ status: "succeeded", result })));
  const out = await gw(fetch).video.generate({ prompt: "A cat surfing", duration: 5, tags: ["smoke"] }, fast);
  assert.equal(out.videos[0].path, "lcs/v.mp4");
  assert.equal(fetch.calls[0].url, "http://gw/v1/video");
  assert.deepEqual(fetch.calls[0].body, { prompt: "A cat surfing", duration: 5, tags: ["smoke"] });
  assert.equal(fetch.calls[1].url, "http://gw/v1/jobs/j1");
});

test("music.createJob, audio.stems and web.crawl lift job options out of the input", async () => {
  const fetch = fakeFetch(json(job(), 202));
  const client = gw(fetch);
  await client.music.createJob({ prompt: "lofi", lyrics: "la", user_id: "u1", webhook_url: "https://app/hook" });
  await client.audio.stems({ path: "lcs/song.mp3", two_stems: "vocals", org_id: "o1", idempotency_key: "s1" });
  await client.web.crawl({ url: "https://example.com", max_pages: 3, ingest: true, tags: ["kb"] });
  assert.deepEqual(fetch.calls[0].body, {
    kind: "music",
    user_id: "u1",
    webhook_url: "https://app/hook",
    input: { prompt: "lofi", lyrics: "la" },
  });
  assert.deepEqual(fetch.calls[1].body, {
    kind: "stems",
    org_id: "o1",
    idempotency_key: "s1",
    input: { path: "lcs/song.mp3", two_stems: "vocals" },
  });
  assert.deepEqual(fetch.calls[2].body, {
    kind: "crawl",
    tags: ["kb"],
    input: { url: "https://example.com", max_pages: 3, ingest: true },
  });
});

test("sync routes: music, processing, web and video models", async () => {
  const fetch = fakeFetch(json({}));
  const client = gw(fetch);
  await client.music.generate({ prompt: "lofi" });
  await client.images.upscale({ path: "lcs/a.png", scale: 4 });
  await client.images.removeBackground({ path: "lcs/a.png", only_mask: true });
  await client.audio.analyze({ path: "lcs/a.mp3" });
  await client.audio.transform({ path: "lcs/a.mp3", normalize_lufs: -14 });
  await client.web.fetch({ url: "https://example.com" });
  await client.web.search({ query: "news", summarize: true });
  await client.video.models();
  assert.deepEqual(
    fetch.calls.map((c) => `${c.init.method} ${c.url.replace("http://gw", "")}`),
    [
      "POST /v1/music",
      "POST /v1/images/upscale",
      "POST /v1/images/remove-background",
      "POST /v1/audio/analyze",
      "POST /v1/audio/transform",
      "POST /v1/web/fetch",
      "POST /v1/web/search",
      "GET /v1/video/models",
    ],
  );
});

test("billed calls are never retried; read-only ones are", async () => {
  const music = fakeFetch(json({ detail: "upstream" }, 502));
  await assert.rejects(gw(music).music.generate({ prompt: "x" }));
  assert.equal(music.calls.length, 1);
  const search = fakeFetch(json({ detail: "upstream" }, 502));
  await assert.rejects(gw(search).web.search({ query: "x" }));
  assert.equal(search.calls.length, 1);
  const page = fakeFetch(json({ detail: "upstream" }, 502), json({ url: "u", content: "c" }));
  assert.equal((await gw(page).web.fetch({ url: "https://example.com" })).content, "c");
});

test("schedules map to their routes", async () => {
  const fetch = fakeFetch(json({}), json({ schedules: [] }), json({}), json({}), new Response(null, { status: 204 }), json(job(), 202));
  const client = gw(fetch);
  await client.schedules.create({ name: "daily", cron: "0 9 * * *", timezone: "Europe/Lisbon", kind: "call", input: {} });
  await client.schedules.list();
  await client.schedules.get("s1");
  await client.schedules.update("s1", { enabled: false, webhook_url: null });
  assert.equal(await client.schedules.delete("s1"), undefined);
  await client.schedules.run("s1");
  assert.deepEqual(
    fetch.calls.map((c) => `${c.init.method} ${c.url.replace("http://gw", "")}`),
    [
      "POST /v1/schedules",
      "GET /v1/schedules",
      "GET /v1/schedules/s1",
      "PATCH /v1/schedules/s1",
      "DELETE /v1/schedules/s1",
      "POST /v1/schedules/s1/run",
    ],
  );
  assert.deepEqual(fetch.calls[3].body, { enabled: false, webhook_url: null });
});

test("calls.create sends Idempotency-Key and retries only with it; wait ends on any outcome", async () => {
  const body = { to: "+14155550123", instructions: "Ask two questions", consent_confirmed: true };
  const fetch = fakeFetch(new Error("down"), json({ id: "c1", status: "queued" }, 202));
  const created = await gw(fetch).calls.create(body, { idempotencyKey: "onboard-42" });
  assert.equal(created.id, "c1");
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[1].init.headers["Idempotency-Key"], "onboard-42");
  assert.deepEqual(fetch.calls[1].body, body);

  const once = fakeFetch(new Error("down"));
  await assert.rejects(gw(once).calls.create(body));
  assert.equal(once.calls.length, 1);
  assert.equal(once.calls[0].init.headers["Idempotency-Key"], undefined);

  const polled = fakeFetch(json({ id: "c1", status: "dialing" }), json({ id: "c1", status: "voicemail", result: null }));
  assert.equal((await gw(polled).calls.wait("c1", fast)).status, "voicemail");
  const hang = fakeFetch(json({ id: "c1", status: "cancelled" }));
  await gw(hang).calls.hangup("c1");
  assert.equal(hang.calls[0].url, "http://gw/v1/calls/c1/hangup");
});

test("models() and models.list() both read the catalog", async () => {
  const catalog = { default_model: "m", allowed_models: [], image_model: "i", models: [], aliases: { bot: "ollama/llama3.2" } };
  const fetch = fakeFetch(json(catalog));
  const client = gw(fetch);
  assert.equal((await client.models()).aliases.bot, "ollama/llama3.2");
  assert.equal((await client.models.list()).default_model, "m");
  assert.equal(fetch.calls.length, 2);
});

test("verifyWebhook accepts the gateway's signature and rejects anything else", async () => {
  const secret = "whsec_test";
  const raw = '{"id":"j1","kind":"video","status":"succeeded","result":{}}';
  // What the gateway sends (Python: hmac.new(secret, body, sha256).hexdigest()).
  const header = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  assert.equal(await signWebhook(raw, secret), header);
  assert.equal(await verifyWebhook(raw, header, secret), true);
  assert.equal(await verifyWebhook(new TextEncoder().encode(raw), header.toUpperCase().replace("SHA256", "sha256"), secret), true);
  assert.equal(await verifyWebhook(raw + " ", header, secret), false);
  assert.equal(await verifyWebhook(raw, header, "other"), false);
  assert.equal(await verifyWebhook(raw, null, secret), false);
  assert.equal(await verifyWebhook(raw, "sha256=zz", secret), false);
  assert.equal(await verifyWebhook(raw, header.replace("sha256=", "sha1="), secret), false);
  assert.equal(await verifyWebhook(raw, header, ""), false);
});
