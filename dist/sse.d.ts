/** Minimal Server-Sent Events parser over a byte stream. */
export declare function parseSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<{
    event?: string;
    data?: string;
}>;
