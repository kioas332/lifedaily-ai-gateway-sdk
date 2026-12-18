import type { CollectedRun, FilePart, StreamEvent } from "./types.js";
type Bytes = Blob | ArrayBuffer | Uint8Array;
/**
 * Builds a file part to attach to a user message: images, PDFs, audio or text files.
 *
 *   content: [{ type: "text", text: "What's in this?" }, await filePart(file)]
 */
export declare function filePart(data: Bytes, mediaType?: string, filename?: string): Promise<FilePart>;
export declare function toBase64(bytes: Uint8Array): string;
/**
 * Reads a whole stream: reply text, images, tool events, plan, thread id and usage; for chat
 * streams also `finish_reason`, the model's `tool_calls` and parsed JSON `data`.
 * Throws AIGatewayStreamError on an `error` event. `onEvent` sees every event as it arrives.
 */
export declare function collect(stream: AsyncIterable<StreamEvent>, onEvent?: (event: StreamEvent) => void): Promise<CollectedRun>;
export {};
