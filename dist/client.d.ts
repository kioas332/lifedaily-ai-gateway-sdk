import type { AccountDataDeleted, AccountHistory, AddDocument, AgentInfo, AgentRunRequest, AgentRunResponse, AudioAnalysis, AudioAnalyzeRequest, AudioTransformRequest, AudioTransformResponse, Call as PhoneCall, CallCreated, CallRequest, CrawlInput, CrawlResult, ImageBackgroundRequest, ImageProcessResponse, ImageUpscaleRequest, InboundRoute, InboundRouteRequest, Job, JobCreate, JobKind, JobKindList, JobList, JobListQuery, JobOptions, JobResultOf, MusicRequest, MusicResponse, Schedule, ScheduleCreate, ScheduleList, ScheduleUpdate, StemsInput, StemsResult, VideoModelsResponse, VideoRequest, VideoResult, WebFetchRequest, WebPage, WebSearchRequest, WebSearchResponse, ChatRequest, ChatResponse, DocumentList, EmbeddingRequest, EmbeddingResponse, FileUrl, ImageRequest, ImageResponse, KnowledgeDocument, KnowledgeDocumentDetail, KnowledgeNamespace, KnowledgeNamespaceStats, KnowledgeSearchRequest, KnowledgeSearchResponse, KnowledgeStats, ListDocumentsQuery, ChatMessage, ModelsResponse, ResyncMode, SpeechRequest, SpeechResponse, StreamEvent, Thread, ToolCall, TranscriptionRequest, TranscriptionResponse, UsageQuery, UsageReport, VoiceSession, VoiceSessionRequest } from "./types.js";
export declare const SDK_VERSION = "0.4.1";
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
/** How `jobs.wait()`, `calls.wait()` and the generate helpers poll. */
export interface WaitOptions {
    /** First wait between polls in ms; it grows 1.5x per poll up to `maxIntervalMs`. Default 2000. */
    intervalMs?: number;
    /** Default 10000. */
    maxIntervalMs?: number;
    /**
     * Give up after this many ms (default 900000, 15 minutes) with `AIGatewayJobError` reason
     * "timeout". The job keeps running: wait again or cancel it. In an Edge Function, keep it
     * under the function's wall-clock limit, or use a webhook instead.
     */
    timeoutMs?: number;
    /** Stops waiting (the job keeps running). */
    signal?: AbortSignal;
    /** Called with each polled state, e.g. to show `progress` and `progress_message`. */
    onProgress?: (job: Job) => void;
    /**
     * Default true: a failed or cancelled job throws `AIGatewayJobError`. False: it is returned
     * like a succeeded one, so check `status` yourself.
     */
    throwOnFailure?: boolean;
}
export interface CallOptions extends RequestOptions {
    /**
     * Sent as `Idempotency-Key`: a retried request returns the first call instead of ringing the
     * person twice. With a key the SDK also retries the request on network errors and 5xx.
     */
    idempotencyKey?: string;
}
/** `/v1/models` as a call (`gateway.models()`) and as `gateway.models.list()`. */
export interface ModelsApi {
    (opts?: RequestOptions): Promise<ModelsResponse>;
    /** Default model, image model, allow-list, aliases and the catalog with each model's capabilities. */
    list(opts?: RequestOptions): Promise<ModelsResponse>;
}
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
    /**
     * Default model, image model, allow-list, aliases and the catalog: each model's provider
     * (OpenRouter or a self-hosted endpoint) and what it supports. Call it, or `models.list()`.
     */
    readonly models: ModelsApi;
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
        /**
         * Enlarge 2x or 4x: Real-ESRGAN on the gateway (default), an OpenRouter model, or a plain
         * resample. Pass `file` or a media `path`. Needs the gateway's `processing` extra. Never retried.
         */
        upscale: (body: ImageUpscaleRequest, opts?: RequestOptions) => Promise<ImageProcessResponse>;
        /** Cut the subject out with a real alpha channel (or get its mask). Never retried. */
        removeBackground: (body: ImageBackgroundRequest, opts?: RequestOptions) => Promise<ImageProcessResponse>;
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
        /** Tempo (BPM), key (with Camelot code) and loudness of a track. Retried (nothing stored). */
        analyze: (body: AudioAnalyzeRequest, opts?: RequestOptions) => Promise<AudioAnalysis>;
        /** Pitch and tempo (independently), loudness normalize (remaster) and format. Never retried. */
        transform: (body: AudioTransformRequest, opts?: RequestOptions) => Promise<AudioTransformResponse>;
        /**
         * Queue a "stems" job (Demucs: vocals, drums, bass, other). Wait with `jobs.wait(job)`.
         * Needs the gateway's `stems` extra; without it the job fails with a clear error.
         */
        stems: (body: StemsInput & JobOptions, opts?: RequestOptions) => Promise<Job<StemsResult>>;
    };
    readonly jobs: {
        /** Job kinds this gateway runs, with each one's input JSON Schema. */
        kinds: (opts?: RequestOptions) => Promise<JobKindList>;
        /**
         * Queue a job; answers at once. Poll with `get`/`wait` or pass `webhook_url`. Retried only
         * with an `idempotency_key` (the same key returns the first job).
         */
        create: <K extends JobKind>(body: JobCreate & {
            kind: K;
        }, opts?: RequestOptions) => Promise<Job<JobResultOf<K>>>;
        get: <R = Record<string, unknown>>(id: string, opts?: RequestOptions) => Promise<Job<R>>;
        /** Newest first; pass `next_cursor` back as `cursor` for older jobs. */
        list: (query?: JobListQuery, opts?: RequestOptions) => Promise<JobList>;
        /** A queued job stops at once, a running one within seconds; ended jobs come back unchanged. */
        cancel: <R = Record<string, unknown>>(id: string, opts?: RequestOptions) => Promise<Job<R>>;
        /**
         * Polls until the job ends and returns it. Throws `AIGatewayJobError` when it failed or was
         * cancelled (unless `throwOnFailure: false`) or when `timeoutMs` passed (the job keeps running).
         */
        wait: <R = Record<string, unknown>>(job: string | Job<R>, wait?: WaitOptions) => Promise<Job<R>>;
    };
    /** Cron schedules that queue a job of `kind` with `input` (e.g. a daily "call" reminder). */
    readonly schedules: {
        /** 409 when your app already has a schedule with this name. Never retried. */
        create: (body: ScheduleCreate, opts?: RequestOptions) => Promise<Schedule>;
        list: (query?: {
            client?: string;
        }, opts?: RequestOptions) => Promise<ScheduleList>;
        get: (id: string, opts?: RequestOptions) => Promise<Schedule>;
        /** Only the fields sent change; `webhook_url: null` removes it. */
        update: (id: string, body: ScheduleUpdate, opts?: RequestOptions) => Promise<Schedule>;
        /** Jobs it already queued stay. */
        delete: (id: string, opts?: RequestOptions) => Promise<void>;
        /** Queue the schedule's job now; its regular times don't change. Never retried. */
        run: (id: string, opts?: RequestOptions) => Promise<Job>;
    };
    readonly video: {
        /** Video models with what each accepts and OpenRouter's prices, for pickers. */
        models: (opts?: RequestOptions) => Promise<VideoModelsResponse>;
        /**
         * Queue a "video" job (422 listing what the model doesn't support). Retried only with an
         * `idempotency_key`. Wait with `jobs.wait(job)` or pass `webhook_url`.
         */
        create: (body: VideoRequest, opts?: RequestOptions) => Promise<Job<VideoResult>>;
        /** `create` then `jobs.wait`: returns the videos. Videos take minutes; mind `timeoutMs`. */
        generate: (body: VideoRequest, wait?: WaitOptions & RequestOptions) => Promise<VideoResult>;
    };
    readonly music: {
        /** One track, synchronously (best for ~30 s clips). Never retried. */
        generate: (body: MusicRequest, opts?: RequestOptions) => Promise<MusicResponse>;
        /** The same as a "music" job, for full songs that take minutes. */
        createJob: (body: MusicRequest & JobOptions, opts?: RequestOptions) => Promise<Job<MusicResponse>>;
    };
    readonly web: {
        /** One public page reduced to its main content (markdown by default). Retried. */
        fetch: (body: WebFetchRequest, opts?: RequestOptions) => Promise<WebPage>;
        /** Live web results; with `summarize`, a cited answer too. Never retried (billed). */
        search: (body: WebSearchRequest, opts?: RequestOptions) => Promise<WebSearchResponse>;
        /** Queue a "crawl" job: one site, breadth first; `ingest` adds pages to the knowledge base. */
        crawl: (body: CrawlInput & JobOptions, opts?: RequestOptions) => Promise<Job<CrawlResult>>;
    };
    /** Phone calls through LiveKit SIP. The gateway needs a SIP trunk (docs/phone-calls.md). */
    readonly calls: {
        /**
         * An agent calls a person who opted in (`consent_confirmed: true`) and follows
         * `instructions`. Pass `idempotencyKey` so a retry never rings twice.
         */
        create: (body: CallRequest, opts?: CallOptions) => Promise<CallCreated>;
        /** Status, transcript (text turns), noted answers, tool calls and duration. */
        get: (id: string, opts?: RequestOptions) => Promise<PhoneCall>;
        /** End a call now (or cancel it before it rings); the transcript so far is kept. */
        hangup: (id: string, opts?: RequestOptions) => Promise<PhoneCall>;
        /**
         * Polls until the call is over (any status but queued, dialing, in_progress) and returns
         * it. Outcomes like "busy" or "voicemail" are returned, not thrown; only a timeout throws.
         */
        wait: (id: string, wait?: Omit<WaitOptions, "onProgress" | "throwOnFailure">) => Promise<PhoneCall>;
        /** Admin clients only: route phone numbers to an agent (virtual receptionist). */
        inboundRoute: (body: InboundRouteRequest, opts?: RequestOptions) => Promise<InboundRoute>;
    };
    /** Queues a job of `kind`, lifting job options and attribution out of `body` into the job. */
    private queue;
    private waitForJob;
    private poll;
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
