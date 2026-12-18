import type { AccountDataDeleted, AccountHistory, AddDocument, AgentInfo, AgentRunRequest, AgentRunResponse, ChatRequest, ChatResponse, DocumentList, EmbeddingRequest, EmbeddingResponse, FileUrl, ImageRequest, ImageResponse, KnowledgeDocument, KnowledgeDocumentDetail, KnowledgeNamespace, KnowledgeNamespaceStats, KnowledgeSearchRequest, KnowledgeSearchResponse, KnowledgeStats, ListDocumentsQuery, ChatMessage, ModelsResponse, ResyncMode, SpeechRequest, SpeechResponse, StreamEvent, Thread, ToolCall, TranscriptionRequest, TranscriptionResponse, UsageQuery, UsageReport, VoiceSession, VoiceSessionRequest } from "./types.js";
export declare const SDK_VERSION = "0.3.1";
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
    results: {
        call: ToolCall;
        content: string;
        error: boolean;
    }[];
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
/**
 * Client for the LifeDaily AI Gateway: models, chat (tools, JSON output, web search), deep
 * agents (with threads, tools and images), images, embeddings, audio, voice calls, the
 * knowledge base, stored files and usage reports.
 *
 * Zero dependencies (global fetch): Node 20+, Deno, Bun, Supabase Edge Functions, Cloudflare
 * Workers, Vercel. Server-side only: the API key is a secret.
 */
export declare class AIGateway {
    private readonly options;
    private readonly baseUrl;
    private readonly fetchImpl;
    private readonly timeoutMs;
    private readonly maxRetries;
    constructor(options: AIGatewayOptions);
    /** A client that acts for one signed-in Life Daily user (their access token). */
    asUser(lifeDailyToken: string): AIGateway;
    health(opts?: RequestOptions): Promise<{
        status: string;
    }>;
    /** Default model, image model, allow-list and the catalog with each model's capabilities. */
    models(opts?: RequestOptions): Promise<ModelsResponse>;
    /** One model completion, no agent loop. Image-output models return `images`. */
    chat(body: ChatRequest, opts?: RequestOptions): Promise<ChatResponse>;
    /** Streamed completion. Iterate with `for await`, or pass it to `collect()`. */
    chatStream(body: ChatRequest, opts?: RequestOptions): AsyncGenerator<StreamEvent>;
    /**
     * A chat whose reply must match a JSON Schema; returns the parsed value as `data`.
     * Throws AIGatewayError if the reply had no JSON (e.g. the model ran out of tokens).
     */
    chatJson<T = unknown>(request: ChatJsonRequest, opts?: RequestOptions): Promise<ChatJsonResult<T>>;
    /**
     * Chat with tools your app runs: calls the model, runs the tools it asks for with
     * `handlers`, sends the results back, and repeats until it answers (or `maxSteps`). A tool
     * without a handler stops the loop with `stop_reason: "approval"`. A handler that throws
     * sends `{"error": message}` to the model as that tool's result.
     */
    runTools(request: RunToolsRequest, opts?: RequestOptions): Promise<RunToolsResult>;
    /** A fresh signed link for one of your stored files, e.g. an image event's `path`. */
    fileUrl(path: string, opts?: RequestOptions): Promise<FileUrl>;
    readonly agents: {
        list: (opts?: RequestOptions) => Promise<AgentInfo[]>;
        /** Run an agent to the end. Pass `thread_id` from an earlier run to continue it. */
        invoke: (name: string, body: AgentRunRequest, opts?: RequestOptions) => Promise<AgentRunResponse>;
        /** Run an agent, streaming text, tool calls, plan updates and images as they happen. */
        stream: (name: string, body: AgentRunRequest, opts?: RequestOptions) => AsyncGenerator<StreamEvent>;
        /** A thread's messages (with fresh image links) and plan. Honours `asUser(token)`. */
        thread: (name: string, threadId: string, opts?: RequestOptions) => Promise<Thread>;
        /** Delete a thread (its checkpoints). Honours `asUser(token)`. */
        deleteThread: (name: string, threadId: string, opts?: RequestOptions) => Promise<void>;
    };
    readonly images: {
        /**
         * Generate images, or edit `images` you pass as references. Stored in your app's media
         * bucket: `url` is a signed link, `path` gets a fresh one with `fileUrl()`. Never retried.
         */
        generate: (body: ImageRequest, opts?: RequestOptions) => Promise<ImageResponse>;
    };
    readonly embeddings: {
        /** Embedding vectors for one text or up to 256, in order. Retried (no side effect). */
        create: (body: EmbeddingRequest, opts?: RequestOptions) => Promise<EmbeddingResponse>;
    };
    readonly audio: {
        /** Speech to text. Attach the audio with `filePart()`. Never retried. */
        transcribe: (body: TranscriptionRequest, opts?: RequestOptions) => Promise<TranscriptionResponse>;
        /** Text to speech: a stored audio file (`url`, `path`). Never retried. */
        speech: (body: SpeechRequest, opts?: RequestOptions) => Promise<SpeechResponse>;
    };
    readonly usage: {
        /** Requests, tokens and cost for your app, grouped by day, user, org, model, kind or tag. */
        report: (query?: UsageQuery, opts?: RequestOptions) => Promise<UsageReport>;
    };
    /**
     * A person's AI data, for Life Daily Account only: needs the `life-daily-id` API key and
     * `asUser(token)` (any Life Daily token of theirs; no app claim needed). Other keys get 403.
     */
    readonly account: {
        /** How many AI conversations the person has saved across every app. */
        history: (opts?: RequestOptions) => Promise<AccountHistory>;
        /** Deletes every saved AI conversation of the person (and their files); returns how many. */
        deleteHistory: (opts?: RequestOptions) => Promise<AccountHistory>;
        /**
         * Deletes everything the gateway keeps about the person: conversations, their files and
         * their own knowledge documents. Call it before deleting the Life Daily account; safe to repeat.
         */
        deleteData: (opts?: RequestOptions) => Promise<AccountDataDeleted>;
    };
    /** Account calls act on one person, so they need `asUser(token)`. */
    private asPerson;
    readonly voice: {
        /**
         * A LiveKit room URL and token for a mic call with an agent. Give `url` and `token` to the
         * person's browser (they're short-lived and scoped to one room); never the API key.
         */
        session: (body?: VoiceSessionRequest, opts?: RequestOptions) => Promise<VoiceSession>;
    };
    readonly knowledge: {
        /** Add a document (file or text). Indexing runs in the background; poll `get` for status. */
        add: (doc: AddDocument, opts?: RequestOptions) => Promise<KnowledgeDocument>;
        list: (query?: ListDocumentsQuery, opts?: RequestOptions) => Promise<DocumentList>;
        /** A document with its chunks. */
        get: (id: string, opts?: RequestOptions) => Promise<KnowledgeDocumentDetail>;
        /** Upload a new version of a document; it is re-indexed. */
        replace: (id: string, file: Blob, filename?: string, opts?: RequestOptions) => Promise<KnowledgeDocument>;
        resync: (id: string, opts?: RequestOptions) => Promise<KnowledgeDocument>;
        /** Re-index stale (default), failed or all documents in a namespace. */
        resyncMany: (body?: KnowledgeNamespace & {
            mode?: ResyncMode;
        }, opts?: RequestOptions) => Promise<{
            queued: number;
        }>;
        delete: (id: string, opts?: RequestOptions) => Promise<void>;
        /** Hybrid search + rerank, as the given organization and user see it. */
        search: (body: KnowledgeSearchRequest, opts?: RequestOptions) => Promise<KnowledgeSearchResponse>;
        /** Organizations and users that have documents, with counts. */
        namespaces: (opts?: RequestOptions) => Promise<KnowledgeNamespaceStats[]>;
        stats: (opts?: RequestOptions) => Promise<KnowledgeStats>;
    };
    private headers;
    /** Sends a call (with retries when allowed) and returns the successful response. */
    private send;
    private json;
    private stream;
}
/** A `tool` message answering `call`, e.g. after the person approved it. */
export declare function toolResult(call: ToolCall | string, value: unknown): ChatMessage;
export declare function toQuery(params: object): string;
