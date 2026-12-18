import { AIGatewayError, AIGatewayJobError, toError } from "./errors.js";
import { parseSse } from "./sse.js";
export const SDK_VERSION = "0.4.1";
const TERMINAL_JOB = new Set(["succeeded", "failed", "cancelled"]);
const LIVE_CALL = new Set(["queued", "dialing", "in_progress"]);
const JOB_OPTION_KEYS = ["org_id", "user_id", "tags", "webhook_url", "run_at", "idempotency_key"];
const enc = encodeURIComponent;
/**
 * Client for the LifeDaily AI Gateway: models, chat (tools, JSON output, web search), deep
 * agents (with threads, tools and images), images (generation, upscale, background removal),
 * embeddings, audio (speech, transcription, analysis, transforms, stems), video, music, web
 * fetch/search/crawl, voice and phone calls, background jobs and schedules, the knowledge
 * base, stored files and usage reports.
 *
 * Zero dependencies (global fetch): Node 20+, Deno, Bun, Supabase Edge Functions, Cloudflare
 * Workers, Vercel. Server-side only: the API key is a secret.
 */
export class AIGateway {
    options;
    baseUrl;
    fetchImpl;
    timeoutMs;
    maxRetries;
    constructor(options) {
        if (!options.baseUrl)
            throw new Error("AIGateway: baseUrl is required");
        if (!options.apiKey)
            throw new Error("AIGateway: apiKey is required");
        const inBrowser = typeof globalThis.window !== "undefined" &&
            typeof globalThis.document !== "undefined";
        if (inBrowser && !options.dangerouslyAllowBrowser) {
            throw new Error("AIGateway: refusing to run in a browser, where the API key would be public. Call the " +
                "gateway from your server (an API route, Edge Function or worker) instead.");
        }
        this.options = options;
        this.baseUrl = options.baseUrl.replace(/\/+$/, "");
        this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
        this.timeoutMs = options.timeoutMs ?? 120_000;
        this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    }
    /** A client that acts for one signed-in Life Daily user (their access token). */
    asUser(lifeDailyToken) {
        return new AIGateway({ ...this.options, lifeDailyToken });
    }
    // -- basics ---------------------------------------------------------------------------
    health(opts) {
        return this.json({ method: "GET", path: "/health", opts, retry: true });
    }
    /**
     * Default model, image model, allow-list, aliases and the catalog: each model's provider
     * (OpenRouter or a self-hosted endpoint) and what it supports. Call it, or `models.list()`.
     */
    models = Object.assign((opts) => this.json({ method: "GET", path: "/v1/models", opts, retry: true }), {
        list: (opts) => this.json({ method: "GET", path: "/v1/models", opts, retry: true }),
    });
    /** One model completion, no agent loop. Image-output models return `images`. */
    chat(body, opts) {
        return this.json({ method: "POST", path: "/v1/chat", body, opts });
    }
    /** Streamed completion. Iterate with `for await`, or pass it to `collect()`. */
    chatStream(body, opts) {
        return this.stream({ method: "POST", path: "/v1/chat/stream", body, opts });
    }
    /**
     * A chat whose reply must match a JSON Schema; returns the parsed value as `data`.
     * Throws AIGatewayError if the reply had no JSON (e.g. the model ran out of tokens).
     */
    async chatJson(request, opts) {
        const { schema, name, strict, ...rest } = request;
        const response = await this.chat({
            ...rest,
            response_format: { type: "json_schema", name: name ?? "output", json_schema: schema, strict: strict ?? true },
        }, opts);
        let data = response.data;
        if (data === undefined || data === null)
            data = parseJsonText(response.message.content);
        if (data === undefined || data === null) {
            throw new AIGatewayError(`AI Gateway returned no JSON data (finish_reason: ${response.finish_reason ?? "unknown"})`, 200, response);
        }
        return { data: data, response };
    }
    /**
     * Chat with tools your app runs: calls the model, runs the tools it asks for with
     * `handlers`, sends the results back, and repeats until it answers (or `maxSteps`). A tool
     * without a handler stops the loop with `stop_reason: "approval"`. A handler that throws
     * sends `{"error": message}` to the model as that tool's result.
     */
    async runTools(request, opts) {
        const { handlers, maxSteps = 5, onStep, ...chat } = request;
        const messages = [...chat.messages];
        const steps = [];
        for (let step = 1;; step++) {
            const response = await this.chat({ ...chat, messages }, opts);
            messages.push(response.message);
            const calls = response.message.tool_calls ?? [];
            const record = { response, results: [] };
            steps.push(record);
            const finish = (stop_reason, pending) => {
                onStep?.(record);
                return { response, messages, steps, stop_reason, pending_tool_calls: pending };
            };
            if (!calls.length)
                return finish("done", []);
            if (step >= Math.max(1, maxSteps))
                return finish("max_steps", calls);
            const pending = [];
            for (const call of calls) {
                const handler = Object.hasOwn(handlers, call.name) ? handlers[call.name] : undefined;
                if (!handler) {
                    pending.push(call);
                    continue;
                }
                let content;
                let error = false;
                try {
                    content = toolContent(await handler(call.arguments ?? {}, call));
                }
                catch (err) {
                    error = true;
                    content = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
                }
                record.results.push({ call, content, error });
                messages.push({ role: "tool", tool_call_id: call.id, content });
            }
            if (pending.length)
                return finish("approval", pending);
            onStep?.(record);
        }
    }
    /** A fresh signed link for one of your stored files, e.g. an image event's `path`. */
    fileUrl(path, opts) {
        return this.json({ method: "GET", path: `/v1/files/url${toQuery({ path })}`, opts, retry: true });
    }
    // -- agents ---------------------------------------------------------------------------
    agents = {
        list: (opts) => this.json({ method: "GET", path: "/v1/agents", opts, retry: true }),
        /** Run an agent to the end. Pass `thread_id` from an earlier run to continue it. */
        invoke: (name, body, opts) => this.json({ method: "POST", path: `/v1/agents/${enc(name)}/invoke`, body, opts }),
        /** Run an agent, streaming text, tool calls, plan updates and images as they happen. */
        stream: (name, body, opts) => this.stream({ method: "POST", path: `/v1/agents/${enc(name)}/stream`, body, opts }),
        /** A thread's messages (with fresh image links) and plan. Honours `asUser(token)`. */
        thread: (name, threadId, opts) => this.json({ method: "GET", path: `/v1/agents/${enc(name)}/threads/${enc(threadId)}`, opts, retry: true }),
        /** Delete a thread (its checkpoints). Honours `asUser(token)`. */
        deleteThread: (name, threadId, opts) => this.json({ method: "DELETE", path: `/v1/agents/${enc(name)}/threads/${enc(threadId)}`, opts, retry: true }),
    };
    // -- media ----------------------------------------------------------------------------
    images = {
        /**
         * Generate images, or edit `images` you pass as references. Stored in your app's media
         * bucket: `url` is a signed link, `path` gets a fresh one with `fileUrl()`. Never retried.
         */
        generate: (body, opts) => this.json({ method: "POST", path: "/v1/images", body, opts }),
        /**
         * Enlarge 2x or 4x: Real-ESRGAN on the gateway (default), an OpenRouter model, or a plain
         * resample. Pass `file` or a media `path`. Needs the gateway's `processing` extra. Never retried.
         */
        upscale: (body, opts) => this.json({ method: "POST", path: "/v1/images/upscale", body, opts }),
        /** Cut the subject out with a real alpha channel (or get its mask). Never retried. */
        removeBackground: (body, opts) => this.json({ method: "POST", path: "/v1/images/remove-background", body, opts }),
    };
    embeddings = {
        /** Embedding vectors for one text or up to 256, in order. Retried (no side effect). */
        create: (body, opts) => this.json({ method: "POST", path: "/v1/embeddings", body, opts, retry: true }),
    };
    audio = {
        /** Speech to text. Attach the audio with `filePart()`. Never retried. */
        transcribe: (body, opts) => this.json({ method: "POST", path: "/v1/audio/transcriptions", body, opts }),
        /** Text to speech: a stored audio file (`url`, `path`). Never retried. */
        speech: (body, opts) => this.json({ method: "POST", path: "/v1/audio/speech", body, opts }),
        /** Tempo (BPM), key (with Camelot code) and loudness of a track. Retried (nothing stored). */
        analyze: (body, opts) => this.json({ method: "POST", path: "/v1/audio/analyze", body, opts, retry: true }),
        /** Pitch and tempo (independently), loudness normalize (remaster) and format. Never retried. */
        transform: (body, opts) => this.json({ method: "POST", path: "/v1/audio/transform", body, opts }),
        /**
         * Queue a "stems" job (Demucs: vocals, drums, bass, other). Wait with `jobs.wait(job)`.
         * Needs the gateway's `stems` extra; without it the job fails with a clear error.
         */
        stems: (body, opts) => this.queue("stems", body, opts),
    };
    // -- jobs and schedules ----------------------------------------------------------------
    jobs = {
        /** Job kinds this gateway runs, with each one's input JSON Schema. */
        kinds: (opts) => this.json({ method: "GET", path: "/v1/jobs/kinds", opts, retry: true }),
        /**
         * Queue a job; answers at once. Poll with `get`/`wait` or pass `webhook_url`. Retried only
         * with an `idempotency_key` (the same key returns the first job).
         */
        create: (body, opts) => this.json({
            method: "POST",
            path: "/v1/jobs",
            body: { ...body, run_at: iso(body.run_at) },
            opts,
            retry: Boolean(body.idempotency_key),
        }),
        get: (id, opts) => this.json({ method: "GET", path: `/v1/jobs/${enc(id)}`, opts, retry: true }),
        /** Newest first; pass `next_cursor` back as `cursor` for older jobs. */
        list: (query = {}, opts) => this.json({ method: "GET", path: `/v1/jobs${toQuery(query)}`, opts, retry: true }),
        /** A queued job stops at once, a running one within seconds; ended jobs come back unchanged. */
        cancel: (id, opts) => this.json({ method: "POST", path: `/v1/jobs/${enc(id)}/cancel`, opts, retry: true }),
        /**
         * Polls until the job ends and returns it. Throws `AIGatewayJobError` when it failed or was
         * cancelled (unless `throwOnFailure: false`) or when `timeoutMs` passed (the job keeps running).
         */
        wait: (job, wait = {}) => this.waitForJob(typeof job === "string" ? job : job.id, wait),
    };
    /** Cron schedules that queue a job of `kind` with `input` (e.g. a daily "call" reminder). */
    schedules = {
        /** 409 when your app already has a schedule with this name. Never retried. */
        create: (body, opts) => this.json({ method: "POST", path: "/v1/schedules", body, opts }),
        list: (query = {}, opts) => this.json({ method: "GET", path: `/v1/schedules${toQuery(query)}`, opts, retry: true }),
        get: (id, opts) => this.json({ method: "GET", path: `/v1/schedules/${enc(id)}`, opts, retry: true }),
        /** Only the fields sent change; `webhook_url: null` removes it. */
        update: (id, body, opts) => this.json({ method: "PATCH", path: `/v1/schedules/${enc(id)}`, body, opts, retry: true }),
        /** Jobs it already queued stay. */
        delete: (id, opts) => this.json({ method: "DELETE", path: `/v1/schedules/${enc(id)}`, opts, retry: true }),
        /** Queue the schedule's job now; its regular times don't change. Never retried. */
        run: (id, opts) => this.json({ method: "POST", path: `/v1/schedules/${enc(id)}/run`, opts }),
    };
    // -- video and music --------------------------------------------------------------------
    video = {
        /** Video models with what each accepts and OpenRouter's prices, for pickers. */
        models: (opts) => this.json({ method: "GET", path: "/v1/video/models", opts, retry: true }),
        /**
         * Queue a "video" job (422 listing what the model doesn't support). Retried only with an
         * `idempotency_key`. Wait with `jobs.wait(job)` or pass `webhook_url`.
         */
        create: (body, opts) => this.json({ method: "POST", path: "/v1/video", body, opts, retry: Boolean(body.idempotency_key) }),
        /** `create` then `jobs.wait`: returns the videos. Videos take minutes; mind `timeoutMs`. */
        generate: async (body, wait = {}) => {
            const job = await this.video.create(body, wait);
            return (await this.jobs.wait(job, wait)).result;
        },
    };
    music = {
        /** One track, synchronously (best for ~30 s clips). Never retried. */
        generate: (body, opts) => this.json({ method: "POST", path: "/v1/music", body, opts }),
        /** The same as a "music" job, for full songs that take minutes. */
        createJob: (body, opts) => this.queue("music", body, opts),
    };
    // -- web ----------------------------------------------------------------------------------
    web = {
        /** One public page reduced to its main content (markdown by default). Retried. */
        fetch: (body, opts) => this.json({ method: "POST", path: "/v1/web/fetch", body, opts, retry: true }),
        /** Live web results; with `summarize`, a cited answer too. Never retried (billed). */
        search: (body, opts) => this.json({ method: "POST", path: "/v1/web/search", body, opts }),
        /** Queue a "crawl" job: one site, breadth first; `ingest` adds pages to the knowledge base. */
        crawl: (body, opts) => this.queue("crawl", body, opts),
    };
    // -- phone calls ----------------------------------------------------------------------------
    /** Phone calls through LiveKit SIP. The gateway needs a SIP trunk (docs/phone-calls.md). */
    calls = {
        /**
         * An agent calls a person who opted in (`consent_confirmed: true`) and follows
         * `instructions`. Pass `idempotencyKey` so a retry never rings twice.
         */
        create: (body, opts = {}) => this.json({
            method: "POST",
            path: "/v1/calls",
            body,
            opts,
            retry: Boolean(opts.idempotencyKey),
            headers: opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : undefined,
        }),
        /** Status, transcript (text turns), noted answers, tool calls and duration. */
        get: (id, opts) => this.json({ method: "GET", path: `/v1/calls/${enc(id)}`, opts, retry: true }),
        /** End a call now (or cancel it before it rings); the transcript so far is kept. */
        hangup: (id, opts) => this.json({ method: "POST", path: `/v1/calls/${enc(id)}/hangup`, opts, retry: true }),
        /**
         * Polls until the call is over (any status but queued, dialing, in_progress) and returns
         * it. Outcomes like "busy" or "voicemail" are returned, not thrown; only a timeout throws.
         */
        wait: (id, wait = {}) => this.poll((signal) => this.calls.get(id, { signal }), (call) => !LIVE_CALL.has(call.status), wait, `call ${id}`),
        /** Admin clients only: route phone numbers to an agent (virtual receptionist). */
        inboundRoute: (body, opts) => this.json({ method: "POST", path: "/v1/calls/inbound", body, opts }),
    };
    /** Queues a job of `kind`, lifting job options and attribution out of `body` into the job. */
    queue(kind, body, opts) {
        const input = { ...body };
        const job = { kind };
        for (const key of JOB_OPTION_KEYS) {
            if (input[key] !== undefined)
                job[key] = input[key];
            delete input[key];
        }
        return this.jobs.create({ ...job, kind, input }, opts);
    }
    async waitForJob(id, wait) {
        const job = await this.poll((signal) => this.jobs.get(id, { signal }), (j) => {
            wait.onProgress?.(j);
            return TERMINAL_JOB.has(j.status);
        }, wait, `job ${id}`);
        if (job.status !== "succeeded" && wait.throwOnFailure !== false) {
            const reason = job.status === "cancelled" ? "cancelled" : "failed";
            throw new AIGatewayJobError(`AI Gateway job ${id} ${job.status}: ${job.error ?? "no reason given"}`, reason, job);
        }
        return job;
    }
    async poll(fetchOnce, isDone, wait, label) {
        const timeoutMs = wait.timeoutMs ?? 900_000;
        const maxInterval = Math.max(1, wait.maxIntervalMs ?? 10_000);
        let interval = Math.max(1, wait.intervalMs ?? 2_000);
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const value = await fetchOnce(wait.signal);
            if (isDone(value))
                return value;
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new AIGatewayJobError(`AI Gateway: gave up waiting for ${label} after ${timeoutMs} ms`, "timeout", value);
            }
            await abortableSleep(Math.min(interval, left), wait.signal);
            interval = Math.min(maxInterval, interval * 1.5);
        }
    }
    // -- usage ----------------------------------------------------------------------------
    usage = {
        /** Requests, tokens and cost for your app, grouped by day, user, org, model, kind or tag. */
        report: (query = {}, opts) => {
            const params = { ...query, since: iso(query.since), until: iso(query.until) };
            return this.json({ method: "GET", path: `/v1/usage${toQuery(params)}`, opts, retry: true });
        },
    };
    // -- Life Daily Account -----------------------------------------------------------------
    /**
     * A person's AI data, for Life Daily Account only: needs the `life-daily-id` API key and
     * `asUser(token)` (any Life Daily token of theirs; no app claim needed). Other keys get 403.
     */
    account = {
        /** How many AI conversations the person has saved across every app. */
        history: (opts) => this.asPerson({ method: "GET", path: "/v1/account/history", opts, retry: true }),
        /** Deletes every saved AI conversation of the person (and their files); returns how many. */
        deleteHistory: (opts) => this.asPerson({ method: "DELETE", path: "/v1/account/history", opts, retry: true }),
        /**
         * Deletes everything the gateway keeps about the person: conversations, their files and
         * their own knowledge documents. Call it before deleting the Life Daily account; safe to repeat.
         */
        deleteData: (opts) => this.asPerson({ method: "DELETE", path: "/v1/account/data", opts, retry: true }),
    };
    /** Account calls act on one person, so they need `asUser(token)`. */
    asPerson(call) {
        if (!this.options.lifeDailyToken) {
            return Promise.reject(new Error("Account calls need the person's Life Daily token: use gateway.asUser(token)."));
        }
        return this.json(call);
    }
    // -- voice ----------------------------------------------------------------------------
    voice = {
        /**
         * A LiveKit room URL and token for a mic call with an agent. Give `url` and `token` to the
         * person's browser (they're short-lived and scoped to one room); never the API key.
         */
        session: (body = {}, opts) => this.json({ method: "POST", path: "/v1/voice/session", body, opts, retry: true }),
    };
    // -- knowledge base -------------------------------------------------------------------
    knowledge = {
        /** Add a document (file or text). Indexing runs in the background; poll `get` for status. */
        add: (doc, opts) => {
            const form = new FormData();
            if (doc.file)
                form.set("file", doc.file, doc.filename ?? fileName(doc.file));
            if (doc.text !== undefined)
                form.set("text", doc.text);
            if (doc.title)
                form.set("title", doc.title);
            if (doc.org_id)
                form.set("org_id", doc.org_id);
            if (doc.user_id)
                form.set("user_id", doc.user_id);
            if (doc.metadata)
                form.set("metadata", JSON.stringify(doc.metadata));
            return this.json({ method: "POST", path: "/v1/knowledge/documents", body: form, opts });
        },
        list: (query = {}, opts) => this.json({ method: "GET", path: `/v1/knowledge/documents${toQuery(query)}`, opts, retry: true }),
        /** A document with its chunks. */
        get: (id, opts) => this.json({ method: "GET", path: `/v1/knowledge/documents/${enc(id)}`, opts, retry: true }),
        /** Upload a new version of a document; it is re-indexed. */
        replace: (id, file, filename, opts) => {
            const form = new FormData();
            form.set("file", file, filename ?? fileName(file));
            return this.json({ method: "PUT", path: `/v1/knowledge/documents/${enc(id)}/source`, body: form, opts });
        },
        resync: (id, opts) => this.json({ method: "POST", path: `/v1/knowledge/documents/${enc(id)}/resync`, opts }),
        /** Re-index stale (default), failed or all documents in a namespace. */
        resyncMany: (body = {}, opts) => this.json({ method: "POST", path: "/v1/knowledge/resync", body, opts }),
        delete: (id, opts) => this.json({ method: "DELETE", path: `/v1/knowledge/documents/${enc(id)}`, opts, retry: true }),
        /** Hybrid search + rerank, as the given organization and user see it. */
        search: (body, opts) => this.json({ method: "POST", path: "/v1/knowledge/search", body, opts, retry: true }),
        /** Organizations and users that have documents, with counts. */
        namespaces: (opts) => this.json({ method: "GET", path: "/v1/knowledge/namespaces", opts, retry: true }),
        stats: (opts) => this.json({ method: "GET", path: "/v1/knowledge/stats", opts, retry: true }),
    };
    // -- transport ------------------------------------------------------------------------
    headers(call, isForm) {
        return {
            Authorization: `Bearer ${this.options.apiKey}`,
            "X-AI-Gateway-SDK": `typescript/${SDK_VERSION}`,
            ...(isForm || call.body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(call.accept ? { Accept: call.accept } : {}),
            ...call.headers,
            ...(this.options.lifeDailyToken ? { "X-Life-Daily-Token": this.options.lifeDailyToken } : {}),
        };
    }
    /** Sends a call (with retries when allowed) and returns the successful response. */
    async send(call) {
        const isForm = typeof FormData !== "undefined" && call.body instanceof FormData;
        const payload = call.body === undefined ? undefined : isForm ? call.body : JSON.stringify(call.body);
        const attempts = call.retry ? this.maxRetries + 1 : 1;
        for (let attempt = 1;; attempt++) {
            const timeout = new AbortController();
            const timer = setTimeout(() => timeout.abort(new Error("timeout")), this.timeoutMs);
            const signal = call.opts?.signal ? AbortSignal.any([call.opts.signal, timeout.signal]) : timeout.signal;
            const done = () => clearTimeout(timer);
            let res;
            try {
                res = await this.fetchImpl(`${this.baseUrl}${call.path}`, {
                    method: call.method,
                    headers: this.headers(call, isForm),
                    body: payload,
                    signal,
                });
            }
            catch (err) {
                done();
                if (call.opts?.signal?.aborted)
                    throw err;
                const reason = timeout.signal.aborted ? `timed out after ${this.timeoutMs} ms` : "unreachable";
                if (attempt < attempts) {
                    await sleep(backoff(attempt));
                    continue;
                }
                throw new AIGatewayError(`AI Gateway ${reason}: ${call.method} ${call.path}`, 0, undefined, { cause: err });
            }
            if (res.ok)
                return { res, done };
            const text = await res.text().catch(() => "");
            done();
            const error = toError(res.status, text ? safeJson(text) : undefined, res.headers);
            if (attempt < attempts && error.isRetryable) {
                await sleep(retryAfter(res) ?? backoff(attempt));
                continue;
            }
            throw error;
        }
    }
    async json(call) {
        const { res, done } = await this.send(call);
        try {
            const text = await res.text();
            return (text ? safeJson(text) : undefined);
        }
        finally {
            done();
        }
    }
    async *stream(call) {
        const { res, done } = await this.send({ ...call, accept: "text/event-stream" });
        // The timeout covers connecting; a long run may stream for minutes after that.
        done();
        if (!res.body)
            throw new AIGatewayError("AI Gateway returned an empty stream", res.status, undefined);
        for await (const { event, data } of parseSse(res.body)) {
            if (!event || !data)
                continue;
            yield { type: event, ...JSON.parse(data) };
        }
    }
}
/** Content of a `tool` message for a handler's return value: strings as they are, else JSON. */
function toolContent(value) {
    if (typeof value === "string")
        return value;
    return JSON.stringify(value === undefined ? null : value);
}
/** A `tool` message answering `call`, e.g. after the person approved it. */
export function toolResult(call, value) {
    return { role: "tool", tool_call_id: typeof call === "string" ? call : call.id, content: toolContent(value) };
}
/** Fallback when an older gateway didn't fill `data`: parse the reply text (fences allowed). */
function parseJsonText(content) {
    const text = typeof content === "string" ? content : (content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
    const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    if (!body)
        return undefined;
    try {
        return JSON.parse(body);
    }
    catch {
        return undefined;
    }
}
function fileName(file) {
    return typeof File !== "undefined" && file instanceof File && file.name ? file.name : "document";
}
export function toQuery(params) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "")
            search.set(key, String(value));
    }
    const text = search.toString();
    return text ? `?${text}` : "";
}
function safeJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return text;
    }
}
function backoff(attempt) {
    return Math.min(8000, 500 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
}
function retryAfter(res) {
    const value = res.headers.get("retry-after");
    if (!value)
        return undefined;
    const seconds = Number(value);
    return Number.isFinite(seconds) ? Math.min(seconds * 1000, 30_000) : undefined;
}
function iso(value) {
    return value instanceof Date ? value.toISOString() : value;
}
function abortableSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted)
            return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
//# sourceMappingURL=client.js.map