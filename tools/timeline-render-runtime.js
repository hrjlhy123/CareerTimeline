/** A demand-driven frame pump. Input can wake it without losing queued work. */
export function createTimelineFrameScheduler(draw, {
    requestFrame = (callback) => requestAnimationFrame(callback),
    cancelFrame = (id) => cancelAnimationFrame(id),
    onError = (error) => { throw error; },
} = {}) {
    let pending = null;
    let disposed = false;

    const request = () => {
        if (!disposed && pending === null) pending = requestFrame(step);
    };
    const dispose = () => {
        disposed = true;
        if (pending !== null) cancelFrame(pending);
        pending = null;
    };
    const step = (now) => {
        pending = null;
        if (disposed) return;
        try {
            if (draw(now)) request();
        } catch (error) {
            dispose();
            onError(error);
        }
    };

    return { request, dispose, get pending() { return pending !== null; } };
}

export async function fetchTimelineText(url, { signal, fetchImpl = globalThis.fetch, preferGzip = false } = {}) {
    if (preferGzip && typeof DecompressionStream === "function") {
        try {
            const compressed = await fetchImpl(url + ".gz", { signal });
            if (compressed.ok && compressed.body) {
                const stream = compressed.body.pipeThrough(new DecompressionStream("gzip"));
                const source = await new Response(stream).text();
                if (source.trim()) return source;
            }
        } catch {
            // A partial deployment or an invalid archive can use the original model.
            signal?.throwIfAborted();
        }
    }
    const response = await fetchImpl(url, { signal });
    if (!response.ok) {
        throw new Error(`Could not load timeline resource ${url}: HTTP ${response.status}`);
    }
    const source = await response.text();
    if (!source.trim()) throw new Error(`Timeline resource is empty: ${url}`);
    return source;
}

export function parseTimelineCollada(source, Parser = globalThis.DOMParser) {
    const document = new Parser().parseFromString(source, "text/xml");
    if (document.querySelector("parsererror") || document.documentElement?.localName !== "COLLADA") {
        throw new Error("Timeline model is not valid COLLADA XML");
    }
    if (!document.querySelector("visual_scene > node")) {
        throw new Error("Timeline model has no visual scene");
    }
    return document;
}
