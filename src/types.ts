/**
 * Public types of the AI Gateway API. They mirror `ai_gateway/schemas.py`: change both together.
 */

export type Role = "system" | "user" | "assistant" | "tool";

export interface TextPart {
  type: "text";
  text: string;
}

/** An attached file: image, PDF, audio, or text (csv, json, md...). Max 10 MB by default. */
export interface FilePart {
  type: "file";
  media_type: string;
  /** `data:` URL (data:<type>;base64,...) or plain base64. */
  data: string;
  filename?: string;
}

export type ContentPart = TextPart | FilePart;

/** A call the model asked for. Your app runs it and answers with a `tool` message. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  /** Plain text, or parts to attach files to a user message. Defaults to "". */
  content?: string | ContentPart[];
  /** assistant: the tools the model called (send them back unchanged with the history). */
  tool_calls?: ToolCall[] | null;
  /** tool: which call this message answers (required for role "tool"). */
  tool_call_id?: string | null;
}

export interface GeneratedImage {
  /** data: URL (chat image models) or a signed Storage link (agents). */
  url: string;
  media_type: string;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  /**
   * What the call cost, in US dollars: what OpenRouter charged, including what your own
   * provider key paid upstream. Null when unknown.
   */
  cost?: number | null;
  /**
   * True when some of `cost` is the gateway's estimate from published prices, because
   * OpenRouter couldn't report it (a video run on your own provider key).
   */
  cost_estimated?: boolean;
}

/**
 * Who a call is for, recorded with its usage (`usage.report()`). With a Life Daily token the
 * person's own id is recorded instead of `user_id`.
 */
export interface Attribution {
  /** Your app's own organization id (pattern [A-Za-z0-9_.:@|-], up to 200 chars). */
  org_id?: string;
  user_id?: string;
  /** Up to 10 labels for usage reports, e.g. "inbox-sort" (pattern [A-Za-z0-9_.:/-], 64 chars). */
  tags?: string[];
}

/**
 * A function your app offers the model. The gateway never runs it: the reply carries
 * `tool_calls`, your app runs them and sends the results back as `tool` messages.
 */
export interface ToolSpec {
  /** [A-Za-z0-9_-], up to 64 chars. */
  name: string;
  description?: string;
  /** JSON Schema of the arguments (an object schema). */
  parameters?: Record<string, unknown>;
}

/** `auto` (default with tools), `none`, `required`, or the name of one tool to force. */
export type ToolChoice = "auto" | "none" | "required" | (string & {});

/**
 * `json_object`: any JSON object. `json_schema`: JSON matching `json_schema`; the parsed value
 * comes back as `data`.
 */
export type ResponseFormat =
  | { type: "json_object" }
  | { type: "json_schema"; name?: string; json_schema: Record<string, unknown>; strict?: boolean };

export interface ChatRequest extends Attribution {
  messages: ChatMessage[];
  /** OpenRouter model id. Omit to use the gateway default (google/gemini-3.8-flash). */
  model?: string;
  temperature?: number;
  max_tokens?: number;
  /** Ask for JSON; with `json_schema` the parsed value comes back as `data`. */
  response_format?: ResponseFormat | null;
  /** Functions the model may call (up to 64). Your app runs them; see `runTools()`. */
  tools?: ToolSpec[];
  tool_choice?: ToolChoice | null;
  /** Ground the answer in a live web search (costs extra per call). */
  web_search?: boolean;
}

export interface ChatResponse {
  model: string;
  message: ChatMessage;
  finish_reason: string | null;
  usage: Usage;
  /** Filled by image-output models. */
  images: GeneratedImage[];
  /** The parsed JSON, when `response_format` was set. */
  data?: unknown;
}

export interface AgentInfo {
  name: string;
  description: string;
}

export interface AgentRunRequest {
  /**
   * Extra instructions for this run, added to the agent's own (a bot persona, a tone, the app's
   * rules for this screen). Not stored in the thread: send them on every run. Max 8000 chars.
   */
  instructions?: string;
  /** Labels for usage reports (up to 10). */
  tags?: string[];
  /** A single user message, or a full message list. */
  input: string | ChatMessage[];
  /** Pass the thread_id from a previous run to continue that conversation. */
  thread_id?: string;
  model?: string;
  temperature?: number;
  /** Knowledge namespace for the agent's search_knowledge tool (your app's own org and user ids). */
  org_id?: string;
  user_id?: string;
  /** Admin clients (the console) only: search another project's knowledge. */
  project?: string;
}

export interface Todo {
  content: string;
  status: string;
}

export interface AgentRunResponse {
  agent: string;
  model: string;
  thread_id: string;
  output: string;
  todos: Todo[];
  files: Record<string, unknown>;
  usage: Usage;
}

/** A catalog entry: where the model runs and what it supports (`null` = unknown). */
export interface ModelInfo {
  id: string;
  name: string;
  context_length: number | null;
  /** e.g. ["text", "image", "file", "audio"] */
  input_modalities: string[];
  output_modalities: string[];
  /**
   * "openrouter", or the name of a self-hosted OpenAI-compatible endpoint from the gateway's
   * `AI_GATEWAY_MODEL_PROVIDERS` (its models are ids like `ollama/llama3.2`).
   */
  provider: string;
  supports_tools: boolean | null;
  supports_json_schema: boolean | null;
  supports_vision: boolean | null;
  /** chat `web_search` works with this model (OpenRouter only). */
  supports_web_search: boolean;
}

/** Same as `ModelInfo` (the gateway calls it CatalogModel). */
export type CatalogModel = ModelInfo;

export interface ModelsResponse {
  default_model: string;
  allowed_models: string[];
  /** Model the agents' generate_image tool uses. */
  image_model: string;
  models: ModelInfo[];
  /**
   * Stable names your app may send as `model` (e.g. "default-bot") and the real model id each
   * points at; the operator switches models in config only.
   */
  aliases: Record<string, string>;
}

export interface VoiceSessionRequest {
  agent?: string;
  /** Continue an existing chat/agent thread by voice. */
  thread_id?: string;
  model?: string;
  /**
   * Knowledge namespace for the agent's search_knowledge tool during the call, and who the
   * call's usage is attributed to. With `asUser(token)` the user is always the token's person.
   */
  org_id?: string;
  user_id?: string;
  /** Name shown for the caller in the LiveKit room. */
  participant_name?: string;
  /**
   * Extra instructions for the call, added to the agent's own on every model call (as on agent
   * runs). Not stored in the thread. Max 8000 chars.
   */
  instructions?: string;
  /** Labels for the call's usage row (up to 10). */
  tags?: string[];
}

export interface VoiceSession {
  /** LiveKit server URL (wss://...). */
  url: string;
  /** Short-lived LiveKit token for the caller; it also dispatches the voice agent. */
  token: string;
  room: string;
  agent: string;
  thread_id: string;
  expires_in: number;
}

export type StreamEvent =
  | { type: "delta"; content: string }
  | { type: "reasoning"; content: string }
  | {
      type: "tool";
      name: string;
      phase: "call" | "result";
      /** Matches a call to its result. */
      id?: string | null;
      /** Arguments, on `call`. */
      input?: Record<string, unknown> | null;
      /** Tool output (trimmed to 4000 chars), on `result`. */
      output?: string | null;
      error?: boolean;
    }
  | { type: "todos"; todos: Todo[] }
  /** `url` is a signed link that expires; pass `path` to `fileUrl()` for a fresh one. */
  | { type: "image"; url: string; media_type: string; tool_call_id?: string | null; path?: string | null }
  | {
      type: "done";
      model: string;
      thread_id: string | null;
      usage: Usage;
      finish_reason?: string | null;
      /** Chat only: the tools the model called. */
      tool_calls?: ToolCall[];
      /** Chat only: the parsed JSON with `response_format`. */
      data?: unknown;
    }
  | { type: "error"; message: string };

// ---------------------------------------------------------------------------
// Knowledge base (RAG). Your app's documents, per organization and user.
// ---------------------------------------------------------------------------
export type KnowledgeScope = "project" | "org" | "user";
export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export interface KnowledgeDocument {
  id: string;
  project: string;
  org_id: string | null;
  user_id: string | null;
  scope: KnowledgeScope;
  title: string;
  filename: string | null;
  media_type: string;
  byte_size: number;
  content_hash: string;
  metadata: Record<string, unknown>;
  status: DocumentStatus;
  error: string | null;
  chunk_count: number;
  token_count: number;
  embedding_model: string | null;
  chunker_version: number | null;
  created_at: string;
  updated_at: string;
  indexed_at: string | null;
  /** Built with an older embedding model or chunker: resync it. */
  stale: boolean;
}

export interface KnowledgeChunk {
  id: number;
  ord: number;
  heading: string | null;
  content: string;
  token_count: number;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  chunks: KnowledgeChunk[];
}

export interface KnowledgeNamespace {
  /** Omit both for app-wide documents; org_id alone for an organization; add user_id for one user. */
  org_id?: string;
  user_id?: string;
}

export interface AddDocument extends KnowledgeNamespace {
  /** A file (Blob/File) or text; exactly one. */
  file?: Blob;
  filename?: string;
  text?: string;
  title?: string;
  metadata?: Record<string, unknown>;
}

export interface ListDocumentsQuery extends KnowledgeNamespace {
  scope?: KnowledgeScope;
  status?: DocumentStatus;
  stale?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface KnowledgeSearchRequest extends KnowledgeNamespace {
  query: string;
  top_k?: number;
  rerank?: boolean;
}

export interface KnowledgeHit {
  chunk_id: number;
  document_id: string;
  title: string;
  heading: string | null;
  content: string;
  scope: KnowledgeScope;
  org_id: string | null;
  user_id: string | null;
  /** Reranker relevance (0-1) when reranked, else the fused (RRF) score. */
  score: number;
  rerank_score: number | null;
  rrf_score: number;
  vector_similarity: number | null;
  vector_rank: number | null;
  text_rank: number | null;
}

export interface KnowledgeSearchResponse {
  results: KnowledgeHit[];
  reranked: boolean;
  candidates: number;
  embedding_model: string;
  rerank_model: string | null;
  took_ms: number;
}

export interface KnowledgeProjectStats {
  project: string;
  documents: number;
  chunks: number;
  tokens: number;
  bytes: number;
  stale: number;
  organizations: number;
  users: number;
  by_status: Partial<Record<DocumentStatus, number>>;
  by_scope: Partial<Record<KnowledgeScope, number>>;
}

export interface KnowledgeStats {
  embedding_model: string;
  dimensions: number;
  rerank_model: string;
  chunker_version: number;
  projects: KnowledgeProjectStats[];
  chunks_bytes: number;
  index_bytes: number;
  /** Size of the originals in the Storage `knowledge` bucket. */
  sources_bytes: number;
  indexing: number;
}


export interface KnowledgeNamespaceStats {
  org_id: string | null;
  user_id: string | null;
  scope: KnowledgeScope;
  documents: number;
  chunks: number;
}

export type ResyncMode = "stale" | "failed" | "all";

export interface DocumentList {
  documents: KnowledgeDocument[];
  total: number;
}

export interface FileUrl {
  /** Signed link to the file; expires after `expires_in` seconds. */
  url: string;
  expires_in: number;
}

/** What `collect()` gathers from a stream. */
export interface CollectedRun {
  /** The reply text (all `delta` events joined). */
  text: string;
  reasoning: string;
  images: Extract<StreamEvent, { type: "image" }>[];
  tools: Extract<StreamEvent, { type: "tool" }>[];
  todos: Todo[];
  model: string | null;
  thread_id: string | null;
  usage: Usage | null;
  /** From `done` (chat streams). */
  finish_reason: string | null;
  /** Chat streams: the tools the model called (from `done`). */
  tool_calls: ToolCall[];
  /** Chat streams with `response_format`: the parsed JSON (from `done`). */
  data: unknown;
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------
export interface ThreadImage {
  path: string | null;
  media_type: string;
  /** Fresh signed link (or the data: URL of a thread stored without Storage). */
  url: string | null;
}

export interface ThreadMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  /** Tool name, for tool messages. */
  name: string | null;
  tool_calls: ToolCall[];
  images: ThreadImage[];
  /** Names of files the user attached. */
  files: string[];
}

export interface Thread {
  agent: string;
  thread_id: string;
  messages: ThreadMessage[];
  todos: Todo[];
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------
export type AspectRatio = "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";

export interface ImageRequest extends Attribution {
  prompt: string;
  /** Images to edit or build on (reference images), as file parts; up to 4. See `filePart()`. */
  images?: FilePart[];
  model?: string;
  aspect_ratio?: AspectRatio;
  /** Separate generations to run, 1-4 (each may return one or more images). */
  n?: number;
}

export interface StoredImage {
  /** Signed link (expires; pass `path` to `fileUrl()` for a fresh one) or a data: URL. */
  url: string;
  media_type: string;
  path: string | null;
}

export interface ImageResponse {
  model: string;
  images: StoredImage[];
  text: string;
  usage: Usage;
}

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------
export interface EmbeddingRequest extends Attribution {
  /** One text, or up to 256 texts (32000 chars each). */
  input: string | string[];
}

export interface EmbeddingResponse {
  model: string;
  dimensions: number;
  /** One vector per input, in order. */
  embeddings: number[][];
  usage: Usage;
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------
export interface TranscriptionRequest extends Attribution {
  /** The audio, as a file part (`filePart(bytes, "audio/mpeg")`). */
  file: FilePart;
  /** ISO language hint, e.g. "en". Omit to detect it. */
  language?: string;
  /** Names, terms or context that help spell things right. */
  prompt?: string;
  model?: string;
  /** Mark speakers and add [mm:ss] timestamps per paragraph. */
  timestamps?: boolean;
}

export interface TranscriptionResponse {
  model: string;
  text: string;
  usage: Usage;
}

export interface SpeechRequest extends Attribution {
  /** 1-5000 chars. */
  text: string;
  /** Provider voice id; omit for the gateway's default voice. */
  voice?: string;
  /** LiveKit Inference TTS model, e.g. "cartesia/sonic-3"; omit for the default. */
  model?: string;
  language?: string;
}

export interface SpeechResponse {
  model: string;
  voice: string;
  /** Signed link, or a data: URL without Storage. */
  url: string;
  media_type: string;
  path: string | null;
  duration_seconds: number;
  characters: number;
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------
export type UsageKind =
  | "chat"
  | "agent"
  | "image"
  | "embedding"
  | "transcription"
  | "speech"
  | "voice"
  | "knowledge"
  | "video"
  | "music"
  | "processing"
  | "web"
  | "call"
  | "job";
export type UsageGroup = "day" | "user" | "org" | "model" | "kind" | "tag";

export interface UsageQuery {
  /** ISO date-time (or a Date). */
  since?: string | Date;
  until?: string | Date;
  group_by?: UsageGroup;
  /** Admin clients (the console) only: another app's usage. */
  client?: string;
}

export interface UsageRow {
  /** The group's value (a day, user id, model...); null for calls without one. */
  key: string | null;
  requests: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  /** US dollars. */
  cost: number;
  /** The part of `cost` the gateway estimated (see `Usage.cost_estimated`). */
  estimated_cost?: number;
}

export interface UsageReport {
  client: string;
  since: string;
  until: string;
  group_by: UsageGroup;
  rows: UsageRow[];
  total: UsageRow;
  /** The app's daily budget in US dollars, when one is set. */
  daily_budget_usd: number | null;
  spent_today_usd: number;
}

// Life Daily Account (client `life-daily-id` only, with the person's token).

/** Saved AI conversations of one person across every app, or how many were deleted. */
export interface AccountHistory {
  conversations: number;
}

/** Everything the gateway kept about the person (threads, files, documents) is gone. */
export interface AccountDataDeleted {
  deleted: boolean;
}

// ---------------------------------------------------------------------------
// Jobs and schedules. Long work (video, music, stems, crawls, phone calls) runs as a job: you
// get its id at once, then poll (`jobs.get`, `jobs.wait`) or receive a webhook.
// ---------------------------------------------------------------------------
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

/** Job kinds this SDK knows; `jobs.kinds()` lists what a gateway actually runs. */
export type KnownJobKind = "video" | "music" | "stems" | "crawl" | "call";
/** [a-z0-9_.:-], up to 64 chars. */
export type JobKind = KnownJobKind | (string & {});

/** The `result` of a succeeded job, per kind. */
export interface JobResults {
  video: VideoResult;
  music: MusicResponse;
  stems: StemsResult;
  crawl: CrawlResult;
  call: CallResult;
}

export type JobResultOf<K> = K extends keyof JobResults ? JobResults[K] : Record<string, unknown>;

/** Options shared by everything that queues a job. */
export interface JobOptions extends Attribution {
  /** Called once the job ends (succeeded, failed or cancelled). https only. See docs/jobs.md. */
  webhook_url?: string;
  /** Run later (ISO date-time or a Date); default now. */
  run_at?: string | Date;
  /**
   * Same key from the same app returns the job it created first (a retried POST never queues
   * twice). With a key the SDK also retries the create on network errors and 5xx.
   */
  idempotency_key?: string;
}

export interface JobCreate<I = Record<string, unknown>> extends JobOptions {
  kind: JobKind;
  /** Checked against the kind's input schema (`jobs.kinds()`); bad input answers 422. */
  input?: I;
}

export interface Job<R = Record<string, unknown>> {
  id: string;
  client: string;
  kind: string;
  status: JobStatus;
  input: Record<string, unknown>;
  /** What the job returned, once succeeded. */
  result: R | null;
  error: string | null;
  /** 0..1 */
  progress: number;
  /** A short status line to show, e.g. "Rendering". */
  progress_message: string | null;
  user_id: string | null;
  org_id: string | null;
  tags: string[];
  webhook_url: string | null;
  attempt: number;
  max_attempts: number;
  cancel_requested: boolean;
  schedule_id: string | null;
  run_at: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobListQuery {
  status?: JobStatus;
  kind?: JobKind;
  /** 1-200, default 50. */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string;
  /** Admin clients (the console) only: another app's jobs. */
  client?: string;
}

export interface JobList {
  /** Newest first. */
  jobs: Job[];
  /** Pass as `cursor` for older jobs; null on the last page. */
  next_cursor: string | null;
}

export interface JobKindInfo {
  kind: string;
  description: string;
  /** JSON Schema of the kind's `input`. */
  input_schema: Record<string, unknown>;
  timeout_seconds: number;
  max_attempts: number;
}

export interface JobKindList {
  kinds: JobKindInfo[];
}

/** What a job webhook POSTs (`X-AI-Gateway-Event: job.<status>`). Verify it with `verifyWebhook`. */
export interface JobWebhookEvent<R = Record<string, unknown>> {
  id: string;
  kind: string;
  status: "succeeded" | "failed" | "cancelled";
  /** On succeeded. */
  result?: R;
  /** On failed or cancelled. */
  error?: string | null;
}

export interface ScheduleCreate<I = Record<string, unknown>> extends Attribution {
  /** Unique per app. */
  name: string;
  /** Five fields: minute hour day-of-month month day-of-week, e.g. "0 9 * * 1-5". */
  cron: string;
  /** IANA time zone the cron is read in, e.g. "Europe/Lisbon". Default "UTC". */
  timezone?: string;
  kind: JobKind;
  input?: I;
  webhook_url?: string;
  /** Default true. */
  enabled?: boolean;
}

/** Only the fields sent change; `webhook_url: null` removes it. */
export interface ScheduleUpdate {
  name?: string;
  cron?: string;
  timezone?: string;
  input?: Record<string, unknown>;
  webhook_url?: string | null;
  tags?: string[];
  enabled?: boolean;
}

export interface Schedule {
  id: string;
  client: string;
  name: string;
  cron: string;
  timezone: string;
  kind: string;
  input: Record<string, unknown>;
  webhook_url: string | null;
  user_id: string | null;
  org_id: string | null;
  tags: string[];
  enabled: boolean;
  /** Next time it fires (UTC); null while disabled. */
  next_run_at: string | null;
  last_run_at: string | null;
  last_job_id: string | null;
  /** Why the last run couldn't create a job, if it couldn't. */
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduleList {
  schedules: Schedule[];
}

// ---------------------------------------------------------------------------
// Video and music
// ---------------------------------------------------------------------------

/**
 * A file for video or music generation. Give exactly one of `path` (a file in your app's media
 * bucket, e.g. a generated image's `path`; best for large files), `file` (inline, see
 * `filePart()`), or `url` (a public https link the provider can fetch).
 */
export interface MediaInput {
  path?: string;
  file?: FilePart;
  url?: string;
}

export interface VideoInput {
  /** Required by most models; optional for upscalers and image/audio-driven avatars. */
  prompt?: string;
  model?: string;
  /** generate (default), edit or extend `video`; the model must list the task. */
  task?: "generate" | "edit" | "extend";
  aspect_ratio?: string;
  /** e.g. "480p", "720p", "1080p", "4K". */
  resolution?: string;
  /** "WIDTHxHEIGHT", instead of resolution + aspect_ratio. */
  size?: string;
  quality?: "low" | "high";
  /** Seconds (for extend: the added part). -1 = the model decides, where it allows that. */
  duration?: number;
  generate_audio?: boolean;
  seed?: number;
  /** Image-to-video frames. */
  first_frame?: MediaInput;
  last_frame?: MediaInput;
  /** Up to 8 reference images (or clips), e.g. a character or a product. */
  references?: MediaInput[];
  /** Source video for edit, extend and upscale models. */
  video?: MediaInput;
  /** Speech for talking-avatar models. */
  audio?: MediaInput;
  upscale_factor?: number;
  creativity?: number;
  /** Provider options the model lists in `passthrough_parameters`, e.g. {"negativePrompt": "text"}. */
  passthrough?: Record<string, unknown>;
  passthrough_provider?: string;
}

/** `POST /v1/video`: queues a "video" job. */
export interface VideoRequest extends VideoInput, Attribution {
  webhook_url?: string;
  idempotency_key?: string;
}

/** What one video model accepts, for pickers (`video.models()`). */
export interface VideoModelInfo {
  id: string;
  name: string;
  description: string;
  resolutions: string[];
  aspect_ratios: string[];
  sizes: string[];
  qualities: string[];
  /** Allowed `duration` values (-1 = model decides); empty = not settable. */
  durations: number[];
  /** "first_frame" / "last_frame". */
  frame_images: string[];
  /** generate / edit / extend; empty = generate only. */
  tasks: string[];
  generate_audio: boolean;
  seed: boolean;
  upscale: boolean;
  /** text, image, video, audio. */
  inputs: string[];
  required_inputs: string[];
  passthrough_parameters: string[];
  /** OpenRouter's price list as published, e.g. {"duration_seconds_720p": "0.10"} (USD/s). */
  pricing: Record<string, string>;
}

export interface VideoModelsResponse {
  default: string;
  models: VideoModelInfo[];
}

export interface StoredVideo {
  /** Signed link (expires; pass `path` to `fileUrl()` for a fresh one), or a data: URL. */
  url: string;
  path: string | null;
  media_type: string;
  duration_seconds: number | null;
  width: number | null;
  height: number | null;
}

/** `result` of a "video" job. */
export interface VideoResult {
  videos: StoredVideo[];
  model: string;
  usage: Usage;
  /** OpenRouter's job id, for support. */
  upstream_id: string | null;
}

export interface MusicInput {
  /** Style, mood, instruments, tempo, structure. 1-4000 chars. */
  prompt: string;
  /** Words to sing; sections like [Verse] / [Chorus] help. */
  lyrics?: string;
  instrumental?: boolean;
  /** A hint (5-600): clip models make ~30 s, song models choose within their range. */
  duration_seconds?: number;
  model?: string;
  /** Image to draw the mood from (models with image input). */
  image?: MediaInput;
  /** Reference audio (models with audio input). */
  audio?: MediaInput;
  seed?: number;
}

export interface MusicRequest extends MusicInput, Attribution {}

export interface StoredTrack {
  url: string;
  path: string | null;
  media_type: string;
  duration_seconds: number | null;
}

/** `music.generate()` and the `result` of a "music" job. */
export interface MusicResponse {
  tracks: StoredTrack[];
  /** Lyrics or notes the model returned with the audio. */
  text: string;
  model: string;
  usage: Usage;
}

// ---------------------------------------------------------------------------
// Processing (images and audio). `processing` extra + ffmpeg on the gateway; stems need `stems`.
// ---------------------------------------------------------------------------

/** The file to process: inline `file`, or a media-bucket `path` your app owns. Exactly one. */
export interface ProcessingInput extends Attribution {
  file?: FilePart;
  path?: string;
}

export interface ImageUpscaleRequest extends ProcessingInput {
  /** Default 2. */
  scale?: 2 | 4;
  /**
   * local (default): Real-ESRGAN on the gateway (faithful, free). model: an OpenRouter image
   * model re-renders it (sharper on small sources, may change details; billed). resample: Lanczos.
   */
  method?: "local" | "model" | "resample";
  /** method "model" only. */
  model?: string;
  format?: "png" | "webp" | "jpeg";
}

export interface ImageBackgroundRequest extends ProcessingInput {
  /** rembg model; default isnet-general-use. */
  model?: "isnet-general-use" | "u2net" | "u2netp" | "silueta" | "birefnet-general-lite";
  /** Finer edges (hair, fur); slower. */
  alpha_matting?: boolean;
  /** Return the black-and-white mask instead of the cut-out. */
  only_mask?: boolean;
  /** Fill the background with this color (#rrggbb) instead of transparency. */
  background_color?: string;
  format?: "png" | "webp";
}

export interface ProcessedFile {
  /** Signed link (expires; pass `path` to `fileUrl()`), or a data: URL without Storage. */
  url: string;
  path: string | null;
  media_type: string;
  size_bytes: number;
}

export interface ProcessedImage extends ProcessedFile {
  width: number;
  height: number;
}

export interface ImageProcessResponse {
  image: ProcessedImage;
  method: string;
  /** An OpenRouter id, or `local:<name>`. */
  model: string;
  usage: Usage;
}

export type AudioAnalyzeRequest = ProcessingInput;

export interface AudioAnalysis {
  duration_seconds: number;
  sample_rate: number;
  channels: number;
  /** Estimated tempo; null without a beat. */
  bpm: number | null;
  beats: number;
  /** e.g. key "A", mode "minor", key_label "A minor", camelot "8A". */
  key: string | null;
  mode: "major" | "minor" | null;
  key_label: string | null;
  camelot: string | null;
  /** 0..1 */
  key_confidence: number;
  /** Integrated loudness (EBU R128), LUFS; null for near-silent audio. */
  loudness_lufs: number | null;
  peak_dbfs: number | null;
  rms_dbfs: number | null;
}

export interface AudioTransformRequest extends ProcessingInput {
  /** -12..12 semitones, speed unchanged. */
  pitch_semitones?: number;
  /** 0.25..4, pitch unchanged: 1.25 = 25% faster. */
  tempo_ratio?: number;
  /** Normalize loudness to this LUFS target (streaming -14, Apple -16) with a true-peak limiter. */
  normalize_lufs?: number;
  /** Default -1. */
  true_peak_db?: number;
  format?: "wav" | "mp3" | "flac" | "ogg" | "m4a";
}

export interface ProcessedAudio extends ProcessedFile {
  duration_seconds: number;
  sample_rate: number;
}

export interface AudioTransformResponse {
  audio: ProcessedAudio;
  /** In order, e.g. ["pitch +2 st", "tempo x1.10", "loudness -14 LUFS"]. */
  applied: string[];
  loudness_lufs: number | null;
  usage: Usage;
}

/** Input of a "stems" job. Prefer `path` for long tracks. */
export interface StemsInput extends ProcessingInput {
  /** htdemucs (default): vocals, drums, bass, other; htdemucs_6s adds guitar, piano; htdemucs_ft is cleaner, slower. */
  model?: "htdemucs" | "htdemucs_ft" | "htdemucs_6s";
  /** Split one stem from the rest: returns it and `no_<stem>` (karaoke: "vocals"). */
  two_stems?: "vocals" | "drums" | "bass" | "other" | "guitar" | "piano";
  format?: "wav" | "mp3" | "flac";
}

export interface Stem extends ProcessedFile {
  name: string;
}

/** `result` of a "stems" job. */
export interface StemsResult {
  model: string;
  stems: Stem[];
  duration_seconds: number;
}

// ---------------------------------------------------------------------------
// Web
// ---------------------------------------------------------------------------

export interface WebFetchRequest extends Attribution {
  url: string;
  /** markdown (default): main content; text: main content as plain text; html: raw page. */
  format?: "markdown" | "text" | "html";
  /** 100-200000, default 50000. */
  max_chars?: number;
  include_links?: boolean;
}

export interface WebLink {
  url: string;
  text: string;
}

export interface WebPage {
  url: string;
  /** After redirects. */
  final_url: string;
  title: string | null;
  content: string;
  /** `content` was cut at `max_chars`. */
  truncated: boolean;
  media_type: string;
  links: WebLink[] | null;
  published_at: string | null;
  fetched_at: string;
  status_code: number;
}

export interface WebSearchRequest extends Attribution {
  query: string;
  /** 1-20, default 5. */
  max_results?: number;
  /** Prefer results from the last N days (best effort). */
  recency_days?: number;
  /** Only these domains, e.g. ["example.com", "*.substack.com"]. */
  domains?: string[];
  /** Also write a cited answer (billed as a model call). */
  summarize?: boolean;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  published_at: string | null;
}

export interface WebSearchResponse {
  model: string;
  results: WebSearchResult[];
  answer: string | null;
  usage: Usage;
}

/** Input of a "crawl" job: one site (same host), breadth first, robots.txt honoured. */
export interface CrawlInput {
  url: string;
  /** 1-50, default 10. */
  max_pages?: number;
  /** 0-5, default 2. */
  max_depth?: number;
  /** Globs on the URL path, e.g. ["/blog/*"]. Empty = every path. */
  include_paths?: string[];
  exclude_paths?: string[];
  /** 0.5-10 s between requests, default 1 (a longer robots.txt Crawl-delay wins). */
  delay_seconds?: number;
  /** 500-100000, default 20000. */
  max_chars_per_page?: number;
  /** Also add every page to the knowledge base (your app, plus the job's org and user). */
  ingest?: boolean;
}

export interface CrawledPage {
  url: string;
  title: string | null;
  depth: number;
  content: string;
  truncated: boolean;
  media_type: string;
  published_at: string | null;
  /** With `ingest`: the knowledge document made from it. */
  document_id?: string;
}

/** `result` of a "crawl" job. */
export interface CrawlResult {
  start_url: string;
  pages: CrawledPage[];
  errors: { url: string; error: string }[];
  ingested: number;
}

// ---------------------------------------------------------------------------
// Phone calls (needs a SIP trunk on the gateway; see docs/phone-calls.md)
// ---------------------------------------------------------------------------
export type CallStatus =
  | "queued"
  | "dialing"
  | "in_progress"
  | "completed"
  | "busy"
  | "no_answer"
  | "declined"
  | "voicemail"
  | "failed"
  | "cancelled"
  /** Outside calling hours for `recipient_timezone`; never dialed. */
  | "skipped";

/** An outbound call. Also the `input` of a "call" job (scheduled reminders). */
export interface CallRequest extends Attribution {
  /** E.164, e.g. "+14155550123". */
  to: string;
  /** Caller id (a number of the outbound trunk); omit for the gateway's default. */
  from?: string;
  /** Default "general". */
  agent?: string;
  model?: string;
  /** The script: questions to ask or the reminder to speak, and how to behave. */
  instructions: string;
  /** Said as soon as the callee answers. */
  first_message?: string;
  /** Left on an answering machine; omit to hang up on voicemail. */
  voicemail_message?: string;
  /** 30-3600, default 300. */
  max_duration_seconds?: number;
  /** Functions of your app the agent may call (up to 16). */
  tools?: ToolSpec[];
  /** https: the gateway POSTs each tool call here and speaks from your answer. */
  tool_url?: string;
  /** https: completion webhook (the job's). */
  webhook_url?: string;
  /** IANA zone of the callee: rings only inside calling hours there, else "skipped". */
  recipient_timezone?: string;
  /** Required true: the callee opted in to be called by your app. */
  consent_confirmed: boolean;
}

export interface CallTurn {
  role: "agent" | "caller";
  text: string;
  /** Seconds since the call was answered. */
  at: number;
}

export interface CallToolCall {
  name: string;
  arguments: Record<string, unknown>;
  /** done: your tool_url answered; pending: no tool_url, run it now; error: it failed. */
  status: "done" | "pending" | "error";
  result: unknown;
}

/** The `result` of a "call" job. Calls are never recorded: text turns only. */
export interface CallResult {
  status: CallStatus;
  direction: "outbound" | "inbound";
  to: string | null;
  from: string | null;
  duration_seconds: number;
  transcript: CallTurn[];
  /** Answers the agent noted (question -> answer). */
  answers: Record<string, string>;
  tool_calls: CallToolCall[];
  /** agent, callee, time_limit, voicemail, hangup, error. */
  end_reason: string | null;
  sip_status_code: number | null;
  sip_status: string | null;
  error: string | null;
  usage: Usage;
}

export interface CallCreated {
  id: string;
  status: CallStatus;
}

export interface Call {
  id: string;
  status: CallStatus;
  created_at: string | null;
  finished_at: string | null;
  error: string | null;
  result: CallResult | null;
}

/** Admin: route phone numbers to an agent (virtual receptionist). */
export interface InboundRouteRequest {
  client_id: string;
  name: string;
  numbers?: string[];
  trunk_id?: string;
  agent?: string;
  model?: string;
  instructions: string;
  first_message?: string;
  max_duration_seconds?: number;
  tools?: ToolSpec[];
  tool_url?: string;
  /** Each finished call's CallResult is POSTed here (signed like job webhooks). */
  report_url?: string;
  org_id?: string;
  tags?: string[];
}

export interface InboundRoute {
  trunk_id: string | null;
  dispatch_rule_id: string;
}
