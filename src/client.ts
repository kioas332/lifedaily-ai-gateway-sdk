import { AIGatewayError, toError } from "./errors.js";
import { parseSse } from "./sse.js";
import type {
  AccountDataDeleted,
  AccountHistory,
  AddDocument,
  AgentInfo,
  AgentRunRequest,
  AgentRunResponse,
  ChatRequest,
  ChatResponse,
  DocumentList,
  EmbeddingRequest,
  EmbeddingResponse,
  FileUrl,
  ImageRequest,
  ImageResponse,
  KnowledgeDocument,
  KnowledgeDocumentDetail,
  KnowledgeNamespace,
  KnowledgeNamespaceStats,
  KnowledgeSearchRequest,
  KnowledgeSearchResponse,
  KnowledgeStats,
  ListDocumentsQuery,
  ChatMessage,
  ModelsResponse,
  ResyncMode,
  SpeechRequest,
  SpeechResponse,
  StreamEvent,
  Thread,
  ToolCall,
  TranscriptionRequest,
  TranscriptionResponse,
  UsageQuery,
  UsageReport,
  VoiceSession,
  VoiceSessionRequest,
} from "./types.js";

export const SDK_VERSION = "0.3.1";

/** `chatJson()` input: a chat request plus the JSON Schema the reply must match. */
export type ChatJsonRequest = Omit<ChatRequest, "response_format"> & {
  /** JSON Schema of the reply (usually an object schema). */
  schema: Record<string, unknown>;
  /** Schema name shown to the model ([A-Za-z0-9_-], default "output"). */
  name?: string;
  /** Default true. */
  strict?: boolean;
};

export interface ChatJsonResult<T> {
  data: T;
  response: ChatResponse;
}

/** Runs one tool call. Return anything JSON-serialisable (strings are sent as they are). */
export type ToolHandler = (args: Record<string, unknown>, call: ToolCall) => unknown | Promise<unknown>;

export type RunToolsRequest = ChatRequest & {
  /**
   * Handlers by tool name. A tool the model may call without one (e.g. one that needs the
   * person's approval) stops the loop and comes back in `pending_tool_calls`.
   */
  handlers: Record<string, ToolHandler>;
  /** Most chat calls to make. Default 5. */
  maxSteps?: number;
  /** Called after each step (one chat call and the tools it ran). */
  onStep?: (step: ToolStep) => void;
};

export interface ToolStep {
  response: ChatResponse;
  /** The tool calls this step ran, with what they returned (sent to the model as the content). */
  results: { call: ToolCall; content: string; error: boolean }[];
}

export interface RunToolsResult {
  /** The last chat reply: the final answer when `stop_reason` is "done". */
  response: ChatResponse;
  /** The whole conversation, ready to send again (e.g. after approving `pending_tool_calls`). */
  messages: ChatMessage[];
  steps: ToolStep[];
  /**
   * "done": the model answered without calling tools. "approval": it called tools without a
   * handler (`pending_tool_calls`); add a `tool` message for each (`toolResult()`) and call
   * `runTools` again with `messages`. "max_steps": `maxSteps` was reached; the last calls weren't run.
   */
  stop_reason: "done" | "approval" | "max_steps";
  pending_tool_calls: ToolCall[];
}

export interface AIGatewayOptions {
  /** e.g. http://localhost:8000 */
  baseUrl: string;
  /** Your app's API key (one per app: lifeos, lcs). A secret: server-side only. */
  apiKey: string;
  /**
   * The signed-in person's Life Daily access token (sent as X-Life-Daily-Token). The gateway
   * then takes the user from the token: threads become private to them and knowledge searches
   * run as them. Prefer `gateway.asUser(token)` per request over a shared client.
   */
  lifeDailyToken?: string;
  /** Per-attempt timeout in ms (for streams: until the response starts). Default 120000. */
  timeoutMs?: number;
  /**
   * Retries for calls that are safe to repeat (reads, deletes, search, embeddings, usage, voice
   * tokens) on network errors, 429 and 5xx. Runs, chats, images, audio and uploads are never
   * retried, nor is a 429 for a spent daily budget. Default 2.
   */
  maxRetries?: number;
  /** Custom fetch, e.g. for tests or instrumentation. */
  fetch?: typeof fetch;
  /**
   * The API key would be visible to anyone using the page, so the client refuses to run in a
   * browser. Set this only for local experiments with a throwaway key.
   */
  dangerouslyAllowBrowser?: boolean;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

interface Call {
  method: string;
  path: string;
  body?: unknown;
  opts?: RequestOptions;
  /** Safe to send again if it fails (no side effect that a retry would repeat). */
  retry?: boolean;
  accept?: string;
}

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
  private readonly options: AIGatewayOptions;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: AIGatewayOptions) {
    if (!options.baseUrl) throw new Error("AIGateway: baseUrl is required");
    if (!options.apiKey) throw new Error("AIGateway: apiKey is required");
    const inBrowser =
      typeof (globalThis as { window?: unknown }).window !== "undefined" &&
      typeof (globalThis as { document?: unknown }).document !== "undefined";
    if (inBrowser && !options.dangerouslyAllowBrowser) {
      throw new Error(
        "AIGateway: refusing to run in a browser, where the API key would be public. Call the " +
          "gateway from your server (an API route, Edge Function or worker) instead.",
      );
    }
    this.options = options;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
  }

  /** A client that acts for one signed-in Life Daily user (their access token). */
  asUser(lifeDailyToken: string): AIGateway {
    return new AIGateway({ ...this.options, lifeDailyToken });
  }

  // -- basics ---------------------------------------------------------------------------

  health(opts?: RequestOptions): Promise<{ status: string }> {
    return this.json({ method: "GET", path: "/health", opts, retry: true });
  }

  /** Default model, image model, allow-list and the catalog with each model's capabilities. */
  models(opts?: RequestOptions): Promise<ModelsResponse> {
    return this.json({ method: "GET", path: "/v1/models", opts, retry: true });
  }

  /** One model completion, no agent loop. Image-output models return `images`. */
  chat(body: ChatRequest, opts?: RequestOptions): Promise<ChatResponse> {
    return this.json({ method: "POST", path: "/v1/chat", body, opts });
  }

  /** Streamed completion. Iterate with `for await`, or pass it to `collect()`. */
  chatStream(body: ChatRequest, opts?: RequestOptions): AsyncGenerator<StreamEvent> {
    return this.stream({ method: "POST", path: "/v1/chat/stream", body, opts });
  }

  /**
   * A chat whose reply must match a JSON Schema; returns the parsed value as `data`.
   * Throws AIGatewayError if the reply had no JSON (e.g. the model ran out of tokens).
   */
  async chatJson<T = unknown>(request: ChatJsonRequest, opts?: RequestOptions): Promise<ChatJsonResult<T>> {
    const { schema, name, strict, ...rest } = request;
    const response = await this.chat(
      {
        ...rest,
        response_format: { type: "json_schema", name: name ?? "output", json_schema: schema, strict: strict ?? true },
      },
      opts,
    );
    let data = response.data;
    if (data === undefined || data === null) data = parseJsonText(response.message.content);
    if (data === undefined || data === null) {
      throw new AIGatewayError(
        `AI Gateway returned no JSON data (finish_reason: ${response.finish_reason ?? "unknown"})`,
        200,
        response,
      );
    }
    return { data: data as T, response };
  }

  /**
   * Chat with tools your app runs: calls the model, runs the tools it asks for with
   * `handlers`, sends the results back, and repeats until it answers (or `maxSteps`). A tool
   * without a handler stops the loop with `stop_reason: "approval"`. A handler that throws
   * sends `{"error": message}` to the model as that tool's result.
   */
  async runTools(request: RunToolsRequest, opts?: RequestOptions): Promise<RunToolsResult> {
    const { handlers, maxSteps = 5, onStep, ...chat } = request;
    const messages: ChatMessage[] = [...chat.messages];
    const steps: ToolStep[] = [];
    for (let step = 1; ; step++) {
      const response = await this.chat({ ...chat, messages }, opts);
      messages.push(response.message);
      const calls = response.message.tool_calls ?? [];
      const record: ToolStep = { response, results: [] };
      steps.push(record);
      const finish = (stop_reason: RunToolsResult["stop_reason"], pending: ToolCall[]): RunToolsResult => {
        onStep?.(record);
        return { response, messages, steps, stop_reason, pending_tool_calls: pending };
      };
      if (!calls.length) return finish("done", []);
      if (step >= Math.max(1, maxSteps)) return finish("max_steps", calls);
      const pending: ToolCall[] = [];
      for (const call of calls) {
        const handler = Object.hasOwn(handlers, call.name) ? handlers[call.name] : undefined;
        if (!handler) {
          pending.push(call);
          continue;
        }
        let content: string;
        let error = false;
        try {
          content = toolContent(await handler(call.arguments ?? {}, call));
        } catch (err) {
          error = true;
          content = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
        }
        record.results.push({ call, content, error });
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
      if (pending.length) return finish("approval", pending);
      onStep?.(record);
    }
  }

  /** A fresh signed link for one of your stored files, e.g. an image event's `path`. */
  fileUrl(path: string, opts?: RequestOptions): Promise<FileUrl> {
    return this.json({ method: "GET", path: `/v1/files/url${toQuery({ path })}`, opts, retry: true });
  }

  // -- agents ---------------------------------------------------------------------------

  readonly agents = {
    list: (opts?: RequestOptions): Promise<AgentInfo[]> =>
      this.json({ method: "GET", path: "/v1/agents", opts, retry: true }),
    /** Run an agent to the end. Pass `thread_id` from an earlier run to continue it. */
    invoke: (name: string, body: AgentRunRequest, opts?: RequestOptions): Promise<AgentRunResponse> =>
      this.json({ method: "POST", path: `/v1/agents/${enc(name)}/invoke`, body, opts }),
    /** Run an agent, streaming text, tool calls, plan updates and images as they happen. */
    stream: (name: string, body: AgentRunRequest, opts?: RequestOptions): AsyncGenerator<StreamEvent> =>
      this.stream({ method: "POST", path: `/v1/agents/${enc(name)}/stream`, body, opts }),
    /** A thread's messages (with fresh image links) and plan. Honours `asUser(token)`. */
    thread: (name: string, threadId: string, opts?: RequestOptions): Promise<Thread> =>
      this.json({ method: "GET", path: `/v1/agents/${enc(name)}/threads/${enc(threadId)}`, opts, retry: true }),
    /** Delete a thread (its checkpoints). Honours `asUser(token)`. */
    deleteThread: (name: string, threadId: string, opts?: RequestOptions): Promise<void> =>
      this.json({ method: "DELETE", path: `/v1/agents/${enc(name)}/threads/${enc(threadId)}`, opts, retry: true }),
  };

  // -- media ----------------------------------------------------------------------------

  readonly images = {
    /**
     * Generate images, or edit `images` you pass as references. Stored in your app's media
     * bucket: `url` is a signed link, `path` gets a fresh one with `fileUrl()`. Never retried.
     */
    generate: (body: ImageRequest, opts?: RequestOptions): Promise<ImageResponse> =>
      this.json({ method: "POST", path: "/v1/images", body, opts }),
  };

  readonly embeddings = {
    /** Embedding vectors for one text or up to 256, in order. Retried (no side effect). */
    create: (body: EmbeddingRequest, opts?: RequestOptions): Promise<EmbeddingResponse> =>
      this.json({ method: "POST", path: "/v1/embeddings", body, opts, retry: true }),
  };

  readonly audio = {
    /** Speech to text. Attach the audio with `filePart()`. Never retried. */
    transcribe: (body: TranscriptionRequest, opts?: RequestOptions): Promise<TranscriptionResponse> =>
      this.json({ method: "POST", path: "/v1/audio/transcriptions", body, opts }),
    /** Text to speech: a stored audio file (`url`, `path`). Never retried. */
    speech: (body: SpeechRequest, opts?: RequestOptions): Promise<SpeechResponse> =>
      this.json({ method: "POST", path: "/v1/audio/speech", body, opts }),
  };

  // -- usage ----------------------------------------------------------------------------

  readonly usage = {
    /** Requests, tokens and cost for your app, grouped by day, user, org, model, kind or tag. */
    report: (query: UsageQuery = {}, opts?: RequestOptions): Promise<UsageReport> => {
      const iso = (v: string | Date | undefined) => (v instanceof Date ? v.toISOString() : v);
      const params = { ...query, since: iso(query.since), until: iso(query.until) };
      return this.json({ method: "GET", path: `/v1/usage${toQuery(params)}`, opts, retry: true });
    },
  };

  // -- Life Daily Account -----------------------------------------------------------------

  /**
   * A person's AI data, for Life Daily Account only: needs the `life-daily-id` API key and
   * `asUser(token)` (any Life Daily token of theirs; no app claim needed). Other keys get 403.
   */
  readonly account = {
    /** How many AI conversations the person has saved across every app. */
    history: (opts?: RequestOptions): Promise<AccountHistory> =>
      this.asPerson({ method: "GET", path: "/v1/account/history", opts, retry: true }),
    /** Deletes every saved AI conversation of the person (and their files); returns how many. */
    deleteHistory: (opts?: RequestOptions): Promise<AccountHistory> =>
      this.asPerson({ method: "DELETE", path: "/v1/account/history", opts, retry: true }),
    /**
     * Deletes everything the gateway keeps about the person: conversations, their files and
     * their own knowledge documents. Call it before deleting the Life Daily account; safe to repeat.
     */
    deleteData: (opts?: RequestOptions): Promise<AccountDataDeleted> =>
      this.asPerson({ method: "DELETE", path: "/v1/account/data", opts, retry: true }),
  };

  /** Account calls act on one person, so they need `asUser(token)`. */
  private asPerson<T>(call: Call): Promise<T> {
    if (!this.options.lifeDailyToken) {
      return Promise.reject(new Error("Account calls need the person's Life Daily token: use gateway.asUser(token)."));
    }
    return this.json<T>(call);
  }

  // -- voice ----------------------------------------------------------------------------

  readonly voice = {
    /**
     * A LiveKit room URL and token for a mic call with an agent. Give `url` and `token` to the
     * person's browser (they're short-lived and scoped to one room); never the API key.
     */
    session: (body: VoiceSessionRequest = {}, opts?: RequestOptions): Promise<VoiceSession> =>
      this.json({ method: "POST", path: "/v1/voice/session", body, opts, retry: true }),
  };

  // -- knowledge base -------------------------------------------------------------------

  readonly knowledge = {
    /** Add a document (file or text). Indexing runs in the background; poll `get` for status. */
    add: (doc: AddDocument, opts?: RequestOptions): Promise<KnowledgeDocument> => {
      const form = new FormData();
      if (doc.file) form.set("file", doc.file, doc.filename ?? fileName(doc.file));
      if (doc.text !== undefined) form.set("text", doc.text);
      if (doc.title) form.set("title", doc.title);
      if (doc.org_id) form.set("org_id", doc.org_id);
      if (doc.user_id) form.set("user_id", doc.user_id);
      if (doc.metadata) form.set("metadata", JSON.stringify(doc.metadata));
      return this.json({ method: "POST", path: "/v1/knowledge/documents", body: form, opts });
    },
    list: (query: ListDocumentsQuery = {}, opts?: RequestOptions): Promise<DocumentList> =>
      this.json({ method: "GET", path: `/v1/knowledge/documents${toQuery(query)}`, opts, retry: true }),
    /** A document with its chunks. */
    get: (id: string, opts?: RequestOptions): Promise<KnowledgeDocumentDetail> =>
      this.json({ method: "GET", path: `/v1/knowledge/documents/${enc(id)}`, opts, retry: true }),
    /** Upload a new version of a document; it is re-indexed. */
    replace: (id: string, file: Blob, filename?: string, opts?: RequestOptions): Promise<KnowledgeDocument> => {
      const form = new FormData();
      form.set("file", file, filename ?? fileName(file));
      return this.json({ method: "PUT", path: `/v1/knowledge/documents/${enc(id)}/source`, body: form, opts });
    },
    resync: (id: string, opts?: RequestOptions): Promise<KnowledgeDocument> =>
      this.json({ method: "POST", path: `/v1/knowledge/documents/${enc(id)}/resync`, opts }),
    /** Re-index stale (default), failed or all documents in a namespace. */
    resyncMany: (
      body: KnowledgeNamespace & { mode?: ResyncMode } = {},
      opts?: RequestOptions,
    ): Promise<{ queued: number }> => this.json({ method: "POST", path: "/v1/knowledge/resync", body, opts }),
    delete: (id: string, opts?: RequestOptions): Promise<void> =>
      this.json({ method: "DELETE", path: `/v1/knowledge/documents/${enc(id)}`, opts, retry: true }),
    /** Hybrid search + rerank, as the given organization and user see it. */
    search: (body: KnowledgeSearchRequest, opts?: RequestOptions): Promise<KnowledgeSearchResponse> =>
      this.json({ method: "POST", path: "/v1/knowledge/search", body, opts, retry: true }),
    /** Organizations and users that have documents, with counts. */
    namespaces: (opts?: RequestOptions): Promise<KnowledgeNamespaceStats[]> =>
      this.json({ method: "GET", path: "/v1/knowledge/namespaces", opts, retry: true }),
    stats: (opts?: RequestOptions): Promise<KnowledgeStats> =>
      this.json({ method: "GET", path: "/v1/knowledge/stats", opts, retry: true }),
  };

  // -- transport ------------------------------------------------------------------------

  private headers(call: Call, isForm: boolean): Record<string, string> {
    return {
      Authorization: `Bearer ${this.options.apiKey}`,
      "X-AI-Gateway-SDK": `typescript/${SDK_VERSION}`,
      ...(isForm || call.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(call.accept ? { Accept: call.accept } : {}),
      ...(this.options.lifeDailyToken ? { "X-Life-Daily-Token": this.options.lifeDailyToken } : {}),
    };
  }

  /** Sends a call (with retries when allowed) and returns the successful response. */
  private async send(call: Call): Promise<{ res: Response; done: () => void }> {
    const isForm = typeof FormData !== "undefined" && call.body instanceof FormData;
    const payload = call.body === undefined ? undefined : isForm ? (call.body as FormData) : JSON.stringify(call.body);
    const attempts = call.retry ? this.maxRetries + 1 : 1;
    for (let attempt = 1; ; attempt++) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error("timeout")), this.timeoutMs);
      const signal = call.opts?.signal ? AbortSignal.any([call.opts.signal, timeout.signal]) : timeout.signal;
      const done = () => clearTimeout(timer);
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${call.path}`, {
          method: call.method,
          headers: this.headers(call, isForm),
          body: payload,
          signal,
        });
      } catch (err) {
        done();
        if (call.opts?.signal?.aborted) throw err;
        const reason = timeout.signal.aborted ? `timed out after ${this.timeoutMs} ms` : "unreachable";
        if (attempt < attempts) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new AIGatewayError(`AI Gateway ${reason}: ${call.method} ${call.path}`, 0, undefined, { cause: err });
      }
      if (res.ok) return { res, done };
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

  private async json<T>(call: Call): Promise<T> {
    const { res, done } = await this.send(call);
    try {
      const text = await res.text();
      return (text ? safeJson(text) : undefined) as T;
    } finally {
      done();
    }
  }

  private async *stream(call: Call): AsyncGenerator<StreamEvent> {
    const { res, done } = await this.send({ ...call, accept: "text/event-stream" });
    // The timeout covers connecting; a long run may stream for minutes after that.
    done();
    if (!res.body) throw new AIGatewayError("AI Gateway returned an empty stream", res.status, undefined);
    for await (const { event, data } of parseSse(res.body)) {
      if (!event || !data) continue;
      yield { type: event, ...JSON.parse(data) } as StreamEvent;
    }
  }
}

/** Content of a `tool` message for a handler's return value: strings as they are, else JSON. */
function toolContent(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value === undefined ? null : value);
}

/** A `tool` message answering `call`, e.g. after the person approved it. */
export function toolResult(call: ToolCall | string, value: unknown): ChatMessage {
  return { role: "tool", tool_call_id: typeof call === "string" ? call : call.id, content: toolContent(value) };
}

/** Fallback when an older gateway didn't fill `data`: parse the reply text (fences allowed). */
function parseJsonText(content: ChatMessage["content"]): unknown {
  const text = typeof content === "string" ? content : (content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!body) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function fileName(file: Blob): string {
  return typeof File !== "undefined" && file instanceof File && file.name ? file.name : "document";
}

export function toQuery(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function backoff(attempt: number): number {
  return Math.min(8000, 500 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
}

function retryAfter(res: Response): number | undefined {
  const value = res.headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.min(seconds * 1000, 30_000) : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
