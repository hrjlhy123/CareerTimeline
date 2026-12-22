import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { mat4, vec3 } from "gl-matrix";
import { getBoardLabelPlane } from "./calculate.js";
import { find_components } from "./find.js";
import * as layout from "./timeline-layout.js";
import * as runtime from "./timeline-render-runtime.js";
import { scrollProjectListWithWheel, wheelCssPixels } from "./project-list-scroll.js";

// Exercise the renderer's real initialization, events and frame body with an
// isolated GPU/DOM boundary, without a browser or a live database connection.
async function rendererHarness(t, failure) {
    const saved = new Map();
    const setGlobal = (name, value) => {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    };
    t.after(() => {
        for (const [name, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
    });
    const h = { frames: new Map(), resources: [], submits: 0, configured: 0, unconfigured: 0, destroyed: 0, disconnected: 0 };
    let id = 0;
    const resource = (kind) => {
        const value = { kind, destroyed: false, destroy() { this.destroyed = true; }, createView() { return {}; } };
        h.resources.push(value);
        return value;
    };
    const device = new EventTarget();
    Object.assign(device, {
        queue: {
            writeBuffer() {},
            submit() { if (failure === "submit") throw new Error("submit failed"); h.submits++; },
        },
        lost: new Promise((resolve) => { h.loseDevice = resolve; }),
        destroy() { h.destroyed++; },
        createBuffer() { return resource("buffer"); },
        createTexture() { return resource("texture"); },
        createBindGroupLayout() { return {}; }, createBindGroup() { return {}; },
        createPipelineLayout() { return {}; }, createRenderPipeline() { return {}; },
        createShaderModule() { return { getCompilationInfo: async () => ({ messages: failure === "compile" ? [{ type: "error", message: "bad WGSL" }] : [] }) }; },
        createCommandEncoder() {
            return {
                beginRenderPass() { return { setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, drawIndexed() {}, draw() {}, end() {} }; },
                finish() { return {}; },
            };
        },
    });
    const context = {
        configure() { h.configured++; }, unconfigure() { h.unconfigured++; },
        getCurrentTexture() { return { createView() { return {}; } }; },
    };
    const canvas = new EventTarget();
    Object.assign(canvas, { width: 300, height: 150, clientWidth: 300, clientHeight: 150, getContext() { return context; } });
    h.canvas = canvas;
    const window = new EventTarget();
    const add = window.addEventListener.bind(window);
    window.addEventListener = (type, callback, options) => {
        if (type === "DOMContentLoaded") h.initialize = callback;
        else add(type, callback, options);
    };
    window.devicePixelRatio = 1;
    h.window = window;
    const belt = new EventTarget();
    h.belt = belt;
    h.captured = new Set();
    h.captureCalls = [];
    h.beltListeners = [];
    Object.assign(belt, {
        clientWidth: 300, clientHeight: 150,
        computedStyle: { lineHeight: "24px", fontSize: "20px" },
        setPointerCapture(id) { h.captured.add(id); h.captureCalls.push(id); },
        hasPointerCapture(id) { return h.captured.has(id); },
        releasePointerCapture(id) {
            h.captured.delete(id);
            const event = new Event("lostpointercapture");
            Object.defineProperty(event, "pointerId", { value: id });
            belt.dispatchEvent(event);
        },
    });
    const beltAdd = belt.addEventListener.bind(belt);
    belt.addEventListener = (type, callback, options) => {
        h.beltListeners.push({ type, callback, options });
        beltAdd(type, callback, options);
    };
    const hotzoneList = new EventTarget();
    Object.assign(hotzoneList, {
        clientWidth: 400, clientHeight: 200, scrollWidth: 1200, scrollHeight: 200,
        scrollLeft: 0, scrollTop: 0,
        computedStyle: { lineHeight: "24px", fontSize: "20px", overflowX: "auto", overflowY: "hidden", flexDirection: "row" },
    });
    h.hotzoneList = hotzoneList;
    const classes = new Set();
    setGlobal("window", window);
    setGlobal("document", Object.assign(new EventTarget(), {
        hidden: false,
        body: new EventTarget(),
        documentElement: { classList: { add(value) { classes.add(value); }, contains(value) { return classes.has(value); } } },
        querySelector(selector) {
            if (selector === ".hotzone-list") return hotzoneList;
            return selector.startsWith("canvas") ? canvas : belt;
        },
    }));
    setGlobal("getComputedStyle", (element) => element.computedStyle);
    setGlobal("navigator", { gpu: {
        requestAdapter: async () => ({ features: [], requestDevice: async () => device }),
        getPreferredCanvasFormat: () => "bgra8unorm",
    } });
    setGlobal("ResizeObserver", class { observe() {} disconnect() { h.disconnected++; } });
    setGlobal("requestAnimationFrame", (callback) => { h.frames.set(++id, callback); return id; });
    setGlobal("cancelAnimationFrame", (frame) => h.frames.delete(frame));
    setGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2 });
    setGlobal("GPUBufferUsage", { UNIFORM: 1, COPY_DST: 2, STORAGE: 4, VERTEX: 8, INDEX: 16 });
    setGlobal("GPUTextureUsage", { RENDER_ATTACHMENT: 1, TEXTURE_BINDING: 2 });
    setGlobal("fetch", async () => ({ ok: failure !== "http", status: 503, text: async () => "shader" }));
    setGlobal("console", { ...console, log() {}, warn() {} });
    setGlobal("__timelineMocks", {
        find_components, getBoardLabelPlane, mat4, vec3, ...layout, ...runtime, scrollProjectListWithWheel, wheelCssPixels,
        geometryData: async () => {
            if (failure === "model") throw new Error("Invalid COLLADA");
            return {
                size: [20, 50, 20], center: [0, 18, -31.5],
                meshes: Array.from({ length: 9 }, (_, index) => ({
                    name: "Board_Set", id: index, center: [0, 35 - index * 4, -37.5],
                    meshes: [{ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }],
                })),
            };
        },
    });
    const url = new URL("../3D_model.js", import.meta.url);
    let source = await fs.readFile(url, "utf8");
    source = source
        .replace(/^import \{([^}]+)\} from "[^"]+";?$/gm, "const {$1} = globalThis.__timelineMocks;")
        .replaceAll("import.meta.url", JSON.stringify(url.href));
    h.api = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}#${Math.random()}`);
    await h.initialize();
    h.flush = () => {
        const ready = [...h.frames.values()];
        h.frames.clear();
        ready.forEach((callback) => callback(0));
    };
    const input = (target, type, properties) => {
        const event = new Event(type, { cancelable: true });
        for (const [name, value] of Object.entries(properties)) {
            Object.defineProperty(event, name, { value });
        }
        target.dispatchEvent(event);
        return event;
    };
    h.pointer = (type, properties = {}) => input(belt, type, {
        pointerId: 1, pointerType: "touch", isPrimary: true, button: 0,
        clientX: 0, clientY: 0, ...properties,
    });
    h.wheel = (target, properties = {}) => input(target, "wheel", {
        deltaX: 0, deltaY: 0, deltaMode: 0, ...properties,
    });
    h.move = clientX => input(document.body, "mousemove", { clientX });
    // Model only the belt -> year-list click path at the DOM boundary. The
    // production handlers and their capture options determine which runs first.
    h.clickYear = (detail = 1) => {
        const event = new Event("click", { cancelable: true });
        Object.defineProperty(event, "detail", { value: detail });
        const registered = h.beltListeners.filter(({ type, options }) =>
            type === "click" && !options.signal.aborted
        );
        for (const listener of registered.filter(({ options }) => options.capture)) {
            listener.callback(event);
        }
        const delegated = !event.cancelBubble;
        if (delegated) {
            for (const listener of registered.filter(({ options }) => !options.capture)) {
                listener.callback(event);
            }
        }
        return { event, delegated };
    };
    return h;
}

test("first render configures a default-size canvas and stops when idle", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    assert.equal(h.configured, 1);
    assert.equal(h.submits, 1);
    assert.equal((await h.api.getData()).ready, true);
    assert.equal(h.api.getData().modelStates[3].frameCount, -18);
    assert.equal(h.api.getData().timelineMotionSign, 0);
    assert.equal(h.frames.size, 0);
    const events = [];
    h.api.subscribeTimelineFrame((state) => events.push(state));
    h.api.queueTimelineScroll(-90);
    h.flush();
    assert(h.submits > 1);
    h.api.clearTimelineScrollQueue({ stopMotion: true });
    h.flush();
    assert.equal(h.frames.size, 0);
    assert.equal(events.at(-1).moving, false);
});

test("the timeline stops GPU work while hidden and resumes queued work when visible", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    h.api.queueTimelineScroll(-90);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    h.flush();
    h.move(200);
    h.move(100);
    window.dispatchEvent(new Event("resize"));
    assert.equal(h.frames.size, 0);
    assert.equal(h.submits, 1);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(h.frames.size, 1);
    h.flush();
    assert.equal(h.submits, 2);
});

test("card turns discard queued parallax without blocking timeline input or replaying motion", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    h.move(1100);
    h.move(200);
    h.api.setTimelineParallaxPaused(true);
    h.flush();
    h.move(100);
    h.flush();
    assert.equal(h.submits, 1);
    assert.equal(h.frames.size, 0);
    h.api.queueTimelineScroll(-90);
    h.flush();
    assert(h.submits > 1);
    h.api.clearTimelineScrollQueue({ stopMotion: true });
    h.flush();
    const before = h.submits;
    h.api.setTimelineParallaxPaused(false);
    h.move(800);
    h.flush();
    assert.equal(h.submits, before);
    h.move(725);
    h.flush();
    h.flush();
    assert(h.submits > before);
});

test("resize wakes an idle renderer and releases the five old attachments", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    const before = h.api.getData().modelStates[3].frameCount;
    const oldTextures = h.resources.filter((value) => value.kind === "texture");
    assert.equal(oldTextures.length, 5);
    h.canvas.clientWidth = 450;
    h.window.dispatchEvent(new Event("resize"));
    h.flush(); h.flush();
    assert.equal(h.submits, 2);
    assert.equal(h.canvas.width, 450);
    assert.equal(h.api.getData().modelStates[3].frameCount, before);
    assert(oldTextures.every((value) => value.destroyed));
    assert.equal(h.frames.size, 0);
});

for (const failure of ["model", "http", "compile", "submit"]) {
    test(`${failure} failure enters fallback and cleans resources`, async (t) => {
        const h = await rendererHarness(t, failure);
        h.flush();
        assert.equal((await h.api.getData()).fallback, true);
        assert.equal((await h.api.getData()).ready, false);
        assert.equal(h.destroyed, 1);
        assert.equal(h.unconfigured, 1);
        assert(h.resources.every((value) => value.destroyed));
        h.api.queueTimelineScroll(-100);
        assert.equal(h.frames.size, 0);
    });
}

test("device loss cancels pending frames, disconnects observers and publishes fallback", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    const events = [];
    h.api.subscribeTimelineFrame((state) => events.push(state));
    h.api.queueTimelineScroll(-90);
    h.loseDevice({ reason: "unknown", message: "driver reset" });
    await Promise.resolve();
    assert.equal(h.frames.size, 0);
    assert.equal(h.disconnected, 1);
    assert(h.resources.every((value) => value.destroyed));
    assert.equal(events.at(-1).fallback, true);
    assert.match(events.at(-1).reason, /driver reset/);
});

for (const [deltaMode, deltaY] of [[0, 48], [1, 2], [2, 0.32]]) {
    test(`wheel mode ${deltaMode} normalizes the same 48 CSS pixels`, async (t) => {
        const h = await rendererHarness(t);
        h.flush();
        const before = h.api.getData().modelStates[3].frameCount;
        h.wheel(h.window, { deltaMode, deltaY });
        h.flush();
        assert(Math.abs(h.api.getData().modelStates[3].frameCount - before - 0.456) < 1e-9);
    });
}

test("normal line height uses the font size; ctrl+wheel keeps browser zoom", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    const before = h.api.getData().modelStates[3].frameCount;
    h.wheel(h.window, { deltaY: 48, ctrlKey: true });
    assert.equal(h.frames.size, 0);
    h.belt.computedStyle.lineHeight = "normal";
    h.wheel(h.window, { deltaMode: 1, deltaY: 2 });
    h.flush();
    assert(Math.abs(h.api.getData().modelStates[3].frameCount - before - 0.456) < 1e-9);
});

test("horizontal project lists accept horizontal trackpads, vertical wheels and page units", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    assert(h.wheel(h.hotzoneList, { deltaX: 30 }).defaultPrevented);
    assert.equal(h.hotzoneList.scrollLeft, 30);
    h.wheel(h.hotzoneList, { deltaX: 20, deltaY: 3 });
    assert.equal(h.hotzoneList.scrollLeft, 50);
    h.wheel(h.hotzoneList, { deltaMode: 1, deltaY: 2 });
    assert.equal(h.hotzoneList.scrollLeft, 98);
    h.wheel(h.hotzoneList, { deltaMode: 2, deltaY: 1 });
    assert.equal(h.hotzoneList.scrollLeft, 498);
    assert.equal(h.hotzoneList.scrollTop, 0);
    assert.equal(h.frames.size, 0);
    assert.equal(h.wheel(h.hotzoneList, { deltaY: 10, ctrlKey: true }).defaultPrevented, false);
});

test("a vertical project-list layout scrolls vertically instead of trapping the wheel", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    Object.assign(h.hotzoneList, { scrollWidth: 400, scrollHeight: 1000 });
    Object.assign(h.hotzoneList.computedStyle, { overflowX: "hidden", overflowY: "auto", flexDirection: "column" });
    assert(h.wheel(h.hotzoneList, { deltaMode: 2, deltaY: 1 }).defaultPrevented);
    assert.equal(h.hotzoneList.scrollTop, 200);
    assert.equal(h.hotzoneList.scrollLeft, 0);
    assert.equal(h.wheel(h.hotzoneList, { deltaX: 30 }).defaultPrevented, false);
    assert.equal(h.frames.size, 0);
});

test("a light touch tap keeps its native year click and never captures the parent", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    assert.equal(h.pointer("pointerdown", { clientY: 100 }).defaultPrevented, false);
    assert.equal(h.pointer("pointermove", { clientY: 102 }).defaultPrevented, false);
    assert.equal(h.pointer("pointerup", { clientY: 102 }).defaultPrevented, false);
    assert.equal(h.captureCalls.length, 0);
    assert.equal(h.frames.size, 0);
    const click = h.clickYear();
    assert.equal(click.delegated, true);
    assert.equal(click.event.defaultPrevented, false);
});

for (const step of [0.5, 2]) {
    test(`a 50px drag preserves every ${step}px touch sample and suppresses the following click`, async (t) => {
        const h = await rendererHarness(t);
        h.flush();
        const before = h.api.getData().modelStates[3].frameCount;
        h.pointer("pointerdown", { clientY: 100 });
        for (let moved = step; moved <= 50; moved += step) {
            h.pointer("pointermove", { clientY: 100 + moved });
            if (moved <= 4) assert.equal(h.captureCalls.length, 0);
        }
        assert.deepEqual(h.captureCalls, [1]);
        h.flush();
        assert(Math.abs(h.api.getData().modelStates[3].frameCount - before - 0.855) < 1e-9);
        h.pointer("pointerup", { clientY: 150 });
        assert.equal(h.captured.size, 0);
        const click = h.clickYear();
        assert.equal(click.delegated, false);
        assert.equal(click.event.defaultPrevented, true);
        assert.equal(h.clickYear(0).delegated, true);
    });
}

test("horizontal touch selection remains native and unrelated pointers cannot move a drag", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    h.pointer("pointerdown", { clientY: 100 });
    h.pointer("pointerdown", { pointerId: 2, isPrimary: false });
    h.pointer("pointermove", { pointerId: 2, clientY: 150 });
    h.pointer("pointerup", { pointerId: 2, clientY: 150 });
    assert.equal(h.frames.size, 0);
    assert.equal(h.pointer("pointermove", { clientX: 20, clientY: 101 }).defaultPrevented, false);
    assert.equal(h.pointer("pointermove", { clientX: 20, clientY: 130 }).defaultPrevented, false);
    assert.equal(h.captureCalls.length, 0);
    assert.equal(h.frames.size, 0);
    h.pointer("pointerup", { clientX: 20, clientY: 130 });
});

for (const type of ["pointercancel", "lostpointercapture"]) {
    test(`${type} stops a cancelled drag and a fresh tap still works`, async (t) => {
        const h = await rendererHarness(t);
        h.flush();
        h.pointer("pointerdown");
        h.pointer("pointermove", { clientY: 10 });
        h.flush();
        const before = h.api.getData().modelStates[3].frameCount;
        h.pointer(type, { clientY: 10 });
        h.flush();
        assert.equal(h.captured.size, 0);
        assert.equal(h.frames.size, 0);
        assert.equal(h.api.getData().modelStates[3].frameCount, before);
        h.pointer("pointermove", { clientY: 70 });
        assert.equal(h.frames.size, 0);
        h.pointer("pointerdown", { pointerId: 2 });
        h.pointer("pointerup", { pointerId: 2 });
        assert.equal(h.clickYear().delegated, true);
    });
}

test("captured drags keep moving outside the belt and device loss releases capture", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    const before = h.api.getData().modelStates[3].frameCount;
    h.pointer("pointerdown");
    h.pointer("pointermove", { clientY: 10 });
    h.pointer("pointerleave", { clientY: 10 });
    h.pointer("pointermove", { clientY: 30 });
    h.flush();
    assert.notEqual(h.api.getData().modelStates[3].frameCount, before);
    assert(h.captured.has(1));
    h.loseDevice({ reason: "unknown", message: "driver reset" });
    await Promise.resolve();
    assert.equal(h.captured.size, 0);
    assert.equal(h.frames.size, 0);
});

test("moving implicit year-label capture to the belt does not cancel the drag", async (t) => {
    const h = await rendererHarness(t);
    h.flush();
    const before = h.api.getData().modelStates[3].frameCount;
    h.pointer("pointerdown");
    h.pointer("pointermove", { clientY: 5 });
    // The old label's lostpointercapture bubbles to its parent when the
    // browser switches the capture owner from that label to the belt.
    h.pointer("lostpointercapture", { target: { yearLabel: true } });
    assert(h.captured.has(1));
    h.pointer("pointermove", { clientY: 30 });
    h.flush();
    assert.notEqual(h.api.getData().modelStates[3].frameCount, before);
    h.pointer("pointerup", { clientY: 30 });
    assert.equal(h.captured.size, 0);
    assert.equal(h.clickYear().delegated, false);
});
