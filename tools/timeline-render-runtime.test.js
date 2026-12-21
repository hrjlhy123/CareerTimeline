import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import {
    createTimelineFrameScheduler,
    fetchTimelineText,
    parseTimelineCollada,
} from "./timeline-render-runtime.js";

function fakeFrames() {
    let nextId = 0;
    const callbacks = new Map();
    return {
        requestFrame(callback) { callbacks.set(++nextId, callback); return nextId; },
        cancelFrame(id) { callbacks.delete(id); },
        flush() {
            const ready = [...callbacks.values()];
            callbacks.clear();
            ready.forEach((callback) => callback(0));
        },
        get count() { return callbacks.size; },
    };
}

test("renderer stops idle frames, coalesces wakeups and resumes for input", () => {
    const frames = fakeFrames();
    let remaining = 0;
    let draws = 0;
    const pump = createTimelineFrameScheduler(() => {
        draws++;
        return remaining-- > 0;
    }, frames);
    pump.request();
    pump.request();
    assert.equal(frames.count, 1);
    frames.flush();
    assert.equal(draws, 1);
    assert.equal(frames.count, 0);
    remaining = 2;
    pump.request();
    frames.flush(); frames.flush(); frames.flush();
    assert.equal(draws, 4);
    assert.equal(frames.count, 0);
});

test("an input queued during draw survives a settled draw", () => {
    const frames = fakeFrames();
    let draws = 0;
    let pump;
    pump = createTimelineFrameScheduler(() => {
        if (++draws === 1) pump.request();
        return false;
    }, frames);
    pump.request();
    frames.flush();
    assert.equal(frames.count, 1);
    frames.flush();
    assert.equal(draws, 2);
    assert.equal(frames.count, 0);
});

test("render errors stop the loop and report fallback once", () => {
    const frames = fakeFrames();
    const failure = new Error("GPU lost");
    const reported = [];
    const pump = createTimelineFrameScheduler(() => { throw failure; }, {
        ...frames,
        onError: (error) => reported.push(error),
    });
    pump.request();
    frames.flush();
    pump.request();
    assert.deepEqual(reported, [failure]);
    assert.equal(frames.count, 0);
});

test("HTTP failures, empty assets and fetch failures reach the caller", async () => {
    await assert.rejects(fetchTimelineText("model.dae", {
        fetchImpl: async () => ({ ok: false, status: 404 }),
    }), /HTTP 404/);
    await assert.rejects(fetchTimelineText("shader.wgsl", {
        fetchImpl: async () => ({ ok: true, text: async () => " " }),
    }), /empty/);
    await assert.rejects(fetchTimelineText("shader.wgsl", {
        fetchImpl: async () => { throw new Error("offline"); },
    }), /offline/);
    assert.equal(await fetchTimelineText("shader.wgsl", {
        fetchImpl: async () => ({ ok: true, text: async () => "@vertex fn main() {}" }),
    }), "@vertex fn main() {}");
});

test("timeline model prefers gzip, falls back to the original and respects cancellation", async () => {
    for (const [packed, count] of [[gzipSync("model"), 1], ["corrupt", 2], [null, 2]]) {
        const requests = [];
        const model = await fetchTimelineText("model.dae", {
            preferGzip: true,
            fetchImpl: async url => {
                requests.push(url);
                if (!url.endsWith(".gz")) return new Response("model");
                return new Response(packed, { status: packed ? 200 : 404 });
            },
        });
        assert.equal(model, "model");
        assert.deepEqual(requests, ["model.dae.gz", "model.dae"].slice(0, count));
    }
    const stop = new AbortController();
    const requests = [];
    await assert.rejects(fetchTimelineText("model.dae", {
        preferGzip: true,
        signal: stop.signal,
        fetchImpl: async url => {
            requests.push(url);
            stop.abort();
            stop.signal.throwIfAborted();
        },
    }), { name: "AbortError" });
    assert.deepEqual(requests, ["model.dae.gz"]);
});

test("invalid XML, HTML error pages and absent model scenes are rejected", () => {
    const parser = (root, malformed, hasScene) => class {
        parseFromString() {
            return {
                documentElement: { localName: root },
                querySelector(selector) {
                    return selector === "parsererror" ? malformed : hasScene;
                },
            };
        }
    };
    assert.throws(() => parseTimelineCollada("bad xml", parser("COLLADA", true, true)), /valid COLLADA/);
    assert.throws(() => parseTimelineCollada("html", parser("html", false, true)), /valid COLLADA/);
    assert.throws(() => parseTimelineCollada("empty", parser("COLLADA", false, false)), /no visual scene/);
});
