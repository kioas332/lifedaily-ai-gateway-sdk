/** Minimal Server-Sent Events parser over a byte stream. */
export async function* parseSse(stream) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let event;
    let data = [];
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            let newline;
            while ((newline = buffer.search(/\r?\n/)) !== -1) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + (buffer[newline] === "\r" ? 2 : 1));
                if (line === "") {
                    if (data.length)
                        yield { event, data: data.join("\n") };
                    event = undefined;
                    data = [];
                }
                else if (!line.startsWith(":")) {
                    const colon = line.indexOf(":");
                    const field = colon === -1 ? line : line.slice(0, colon);
                    const val = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
                    if (field === "event")
                        event = val;
                    else if (field === "data")
                        data.push(val);
                }
            }
        }
        buffer += decoder.decode();
        if (buffer) {
            const colon = buffer.indexOf(":");
            if (buffer.slice(0, colon) === "data")
                data.push(buffer.slice(colon + 1).replace(/^ /, ""));
        }
        if (data.length)
            yield { event, data: data.join("\n") };
    }
    finally {
        reader.releaseLock();
    }
}
//# sourceMappingURL=sse.js.map