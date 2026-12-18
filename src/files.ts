import { AIGatewayStreamError } from "./errors.js";
import type { CollectedRun, FilePart, StreamEvent } from "./types.js";

type Bytes = Blob | ArrayBuffer | Uint8Array;

/**
 * Builds a file part to attach to a user message: images, PDFs, audio or text files.
 *
 *   content: [{ type: "text", text: "What's in this?" }, await filePart(file)]
 */
export async function filePart(data: Bytes, mediaType?: string, filename?: string): Promise<FilePart> {
  const type = mediaType ?? (data instanceof Blob && data.type ? data.type : "application/octet-stream");
  const name = filename ?? (typeof File !== "undefined" && data instanceof File ? data.name : undefined);
  const bytes =
    data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data instanceof Uint8Array ? data : new Uint8Array(data);
  return { type: "file", media_type: type, data: toBase64(bytes), ...(name ? { filename: name } : {}) };
}

export function toBase64(bytes: Uint8Array): string {
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (B) return B.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Reads a whole stream: reply text, images, tool events, plan, thread id and usage; for chat
 * streams also `finish_reason`, the model's `tool_calls` and parsed JSON `data`.
 * Throws AIGatewayStreamError on an `error` event. `onEvent` sees every event as it arrives.
 */
export async function collect(
  stream: AsyncIterable<StreamEvent>,
  onEvent?: (event: StreamEvent) => void,
): Promise<CollectedRun> {
  const run: CollectedRun = {
    text: "",
    reasoning: "",
    images: [],
    tools: [],
    todos: [],
    model: null,
    thread_id: null,
    usage: null,
    finish_reason: null,
    tool_calls: [],
    data: undefined,
  };
  for await (const event of stream) {
    onEvent?.(event);
    switch (event.type) {
      case "delta":
        run.text += event.content;
        break;
      case "reasoning":
        run.reasoning += event.content;
        break;
      case "image":
        run.images.push(event);
        break;
      case "tool":
        run.tools.push(event);
        break;
      case "todos":
        run.todos = event.todos;
        break;
      case "done":
        run.model = event.model;
        run.thread_id = event.thread_id;
        run.usage = event.usage;
        run.finish_reason = event.finish_reason ?? null;
        run.tool_calls = event.tool_calls ?? [];
        run.data = event.data;
        break;
      case "error":
        throw new AIGatewayStreamError(event.message);
    }
  }
  return run;
}
