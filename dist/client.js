import { AIGatewayError, toError } from "./errors.js";
import { parseSse } from "./sse.js";
export const SDK_VERSION = "0.3.1";
const enc = encodeURIComponent;
/**
 * Client for the LifeDaily AI Gateway: models, chat (tools, JSON output, web search), deep
 * agents (with threads, tools and images), images, embeddings, audio, voice calls, the
 * knowledge base, stored files and usage reports.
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
    /** Default model, image model, allow-list and the catalog with each model's capabilities. */
    models(opts) {
        return this.json({ method: "GET", path: "/v1/models", opts, retry: true });
    }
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
    };
    // -- usage ----------------------------------------------------------------------------
    usage = {
        /** Requests, tokens and cost for your app, grouped by day, user, org, model, kind or tag. */
        report: (query = {}, opts) => {
            const iso = (v) => (v instanceof Date ? v.toISOString() : v);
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
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
//# sourceMappingURL=client.js.map