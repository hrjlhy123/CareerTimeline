import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const interaction = readFileSync(new URL("../interaction.js", import.meta.url), "utf8");
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test("mobile and forced gallery modes retain the gallery with capability fallback", () => {
    function route(search, { mobile = true, graphics = true, gpu = false } = {}) {
        const classes = new Set();
        let redirect;
        const location = { search, replace(url) { redirect = url; } };
        const window = { location };
        const document = {
            documentElement: { dataset: {}, classList: {
                add(name) { classes.add(name); },
                toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
            } },
            addEventListener() {},
            createElement: () => ({ getContext: () => graphics ? {} : null }),
        };
        new Function("navigator", "location", "window", "document", "matchMedia", bootstrap)(
            { gpu: gpu ? {} : undefined }, location, window, document, (query) => ({
                matches: query.includes("prefers-color-scheme") ? query.includes("light") : mobile,
                addEventListener() {},
            }),
        );
        return { classes, redirect, fallback: window.__NO_WEBGPU__ };
    }

    for (const query of ["?project=Shared", "?year=2025&project=Shared&noGraphics", "?noWebGPU", "?modern"]) {
        const result = route(query, { graphics: false });
        assert.equal(result.redirect, undefined, query);
        assert.equal(result.fallback, true, query);
        assert.equal(result.classes.has("no-webgpu"), true, query);
        assert.equal(result.classes.has("deep-link-loading"), query.includes("project="), query);
    }
    const phone = route("", { gpu: true });
    assert.equal(phone.redirect, undefined);
    assert.equal(phone.classes.has("mobile-gallery"), true);
    assert.equal(phone.classes.has("no-webgpu"), false);
    assert.equal(route("", { graphics: false }).fallback, true);
    assert.equal(route("?project=%20").classes.has("deep-link-loading"), false);
    assert.equal(route("?noGraphics", { mobile: false }).redirect, "https://www.hrjlhy.com/index_old.html");
    const desktop = route("?project=Shared&noGraphics", { mobile: false });
    assert.equal(desktop.redirect, undefined);
    assert.equal(desktop.fallback, true);
    assert.equal(desktop.classes.has("mobile-gallery"), false);
});

test("background reveal settles after completion and reset, wakes on resize, and caps mask pixels", () => {
    const start = interaction.indexOf("    function initMainFrameVideoReveal() {");
    const end = interaction.indexOf("    initMainFrameVideoReveal();", start);
    assert.ok(start >= 0 && end > start);
    const reveal = interaction.slice(start, end)
        .replaceAll("import.meta.url", JSON.stringify(new URL("../interaction.js", import.meta.url).href));
    let now = 0;
    let nextId = 0;
    let paints = 0;
    let rect = { left: 0, top: 0, width: 3840, height: 2160 };
    const frames = new Map();
    const timers = new Map();
    const listeners = new Map();
    const ctx = new Proxy({ clearRect() { paints++; } }, {
        get(target, name) { return name in target ? target[name] : () => {}; },
    });
    const canvas = { style: {}, classList: { add() {} }, getContext: () => ctx };
    const mainFrame = { getBoundingClientRect: () => rect };
    const document = {
        querySelector(selector) {
            if (selector === "div.mainFrame") return mainFrame;
            if (selector === ".mainFrame-reveal-canvas") return canvas;
            return null;
        },
        addEventListener(name, callback) { listeners.set(name, callback); },
    };
    const window = {
        devicePixelRatio: 4,
        location: { search: "" },
        addEventListener(name, callback) { listeners.set(name, callback); },
    };
    new Function("document", "window", "Image", "requestAnimationFrame", "performance", "setTimeout", "clearTimeout", "mobileMedia",
        `${reveal}\ninitMainFrameVideoReveal();`)(
        document, window, class Image {},
        (callback) => { frames.set(++nextId, callback); return nextId; },
        { now: () => now },
        (callback, delay) => { timers.set(++nextId, { callback, due: now + delay }); return nextId; },
        (id) => timers.delete(id),
        { matches: false },
    );
    function frame(time) {
        now = time;
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach((callback) => callback(time));
    }
    function idleUntil(time) {
        now = time;
        for (const [id, timer] of [...timers]) {
            if (timer.due > time) continue;
            timers.delete(id);
            timer.callback();
        }
    }
    function move(x, y) {
        listeners.get("pointermove")({ clientX: x, clientY: y, target: { closest: () => null } });
    }

    assert.ok(canvas.width * canvas.height <= 3840 * 2160);
    frame(0);
    assert.equal(frames.size, 0, "The covered mask must be idle too.");
    move(20, 20);
    idleUntil(60_000);
    frame(60_000);
    frame(78_000);
    assert.equal(frames.size, 0, "A completed reveal must not keep repainting.");
    const completedPaints = paints;
    frame(100_000);
    assert.equal(paints, completedPaints);

    rect = { ...rect, width: 8000, height: 5000 };
    listeners.get("resize")();
    assert.ok(canvas.width * canvas.height <= 3840 * 2160);
    assert.equal(frames.size, 1, "Resizing wakes exactly one repaint after completion.");
    frame(100_000);
    assert.equal(paints, completedPaints + 1);
    assert.equal(frames.size, 0);

    now = 100_200;
    move(300, 300);
    assert.equal(frames.size, 1, "Pointer movement wakes the completed mask to shrink it.");
    let resetFrames = 0;
    while (frames.size && resetFrames++ < 1000) frame(now + 16);
    assert.ok(resetFrames > 1 && resetFrames < 1000);
    assert.equal(frames.size, 0, "The reset animation must also settle.");
});
