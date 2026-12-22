import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initConceptReveal } from "./concept-reveal.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test("mobile and forced gallery modes retain the gallery with capability fallback", () => {
    function route(search, { mobile = true, graphics = true, gpu = false } = {}) {
        const classes = new Set();
        let probes = 0;
        let redirect;
        const location = { search, replace(url) { redirect = url; } };
        const window = { location };
        const document = {
            documentElement: { dataset: {}, classList: {
                add(name) { classes.add(name); },
                toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
            } },
            addEventListener() {},
            createElement: () => ({ getContext() { probes++; return graphics ? {} : null; } }),
        };
        new Function("navigator", "location", "window", "document", "matchMedia", bootstrap)(
            { gpu: gpu ? {} : undefined }, location, window, document, (query) => ({
                matches: query.includes("prefers-color-scheme") ? query.includes("light") : mobile,
                addEventListener() {},
            }),
        );
        return { classes, redirect, probes, fallback: window.__NO_WEBGPU__ };
    }

    for (const query of ["?project=Shared", "?year=2025&project=Shared&noGraphics", "?noWebGPU", "?modern"]) {
        const result = route(query, { graphics: false });
        assert.equal(route(query, { mobile: false }).probes, 0, query);
        assert.equal(result.redirect, undefined, query);
        assert.equal(result.fallback, true, query);
        assert.equal(result.classes.has("no-webgpu"), true, query);
        assert.equal(result.classes.has("deep-link-loading"), query.includes("project="), query);
    }
    const phone = route("", { gpu: true });
    assert.equal(phone.probes, 0);
    assert.equal(route("", { mobile: false }).probes, 1);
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

function conceptScene(mailbox) {
    let now = 0;
    let nextId = 0;
    let paints = 0;
    const rect = { left: 0, top: 0, width: 3840, height: 2160 };
    const frames = new Map();
    const timers = new Map();
    const listeners = new Map();
    const ctx = new Proxy({ fill() { paints++; } }, {
        get(target, name) { return name in target ? target[name] : () => {}; },
    });
    const canvas = { style: {}, getContext: () => ctx };
    const classes = new Set();
    const properties = new Map();
    const opacity = () => Number(properties.get("--gallery-foreground-opacity") ?? 1);
    const sheet = {
        classList: {
            add: name => classes.add(name),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
        },
        style: {},
    };
    const elements = {
        ".mainFrame": {
            getBoundingClientRect: () => rect,
            style: {
                setProperty: (name, value) => properties.set(name, value),
                removeProperty: name => properties.delete(name),
            },
            addEventListener() {},
        },
        ".mailboxSlot": sheet,
        ".concept-mailbox": mailbox,
        ".mainFrame-reveal-canvas": canvas,
        "#concept-edge": { setAttribute() {} },
        ".conceptDesign": { naturalWidth: 3840, currentSrc: "drawing.avif", addEventListener() {} },
        ".concept-light": { getContext: () => null },
    };
    const window = {
        performance: { now: () => now },
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame(callback) { frames.set(++nextId, callback); return nextId; },
        setTimeout(callback, delay) { timers.set(++nextId, { callback, due: now + delay }); return nextId; },
        clearTimeout(id) { timers.delete(id); },
        addEventListener(name, callback) { listeners.set(name, callback); },
    };
    const mobile = { matches: false, addEventListener() {} };
    const root = {
        defaultView: window,
        querySelector: selector => elements[selector],
        addEventListener(name, callback) { listeners.set(name, callback); },
    };
    initConceptReveal(mobile, root);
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
    function move(x, y, target = elements[".mainFrame"]) {
        listeners.get("pointermove")({ clientX: x, clientY: y, target });
    }
    return {
        frame, idleUntil, move, mobile, timers, frames, opacity, properties, classes, sheet,
        canvas, rect, elements, listeners, root,
        get now() { return now; },
        get paints() { return paints; },
    };
}

const conceptIdle = 120_000;
const conceptDuration = 25_000;
const conceptClose = 5_000;

test("the concept reveal waits two minutes, opens over 25 seconds and reuses its texture", () => {
    const scene = conceptScene();
    const { frame, idleUntil, move, mobile, timers, frames, opacity, classes, sheet,
        canvas, rect, listeners, properties } = scene;

    frame(0);
    assert.equal(frames.size, 0, "The covered mask must be idle too.");
    mobile.matches = true;
    move(20, 20);
    assert.equal(timers.size, 0);
    mobile.matches = false;
    move(20, 20);
    idleUntil(conceptIdle - 1);
    assert.equal(scene.paints, 0);
    assert.equal(frames.size, 0);
    idleUntil(conceptIdle);
    frame(conceptIdle);
    assert.equal(opacity(), 1);
    frame(conceptIdle + conceptDuration / 2);
    assert.ok(opacity() < 1 && opacity() > 0.1);
    assert.ok(classes.has("is-revealing"));
    assert.ok(!classes.has("is-readable"));
    assert.equal(sheet.style.maskImage, 'url("drawing.avif")');
    assert.ok(canvas.width * canvas.height <= 3840 * 2160);
    assert.ok(scene.paints > 0);
    frame(conceptIdle + conceptDuration - 1);
    assert.equal(frames.size, 1, "The reveal is still animating before the 25-second mark.");
    frame(conceptIdle + conceptDuration);
    assert.equal(opacity(), 0.1);
    assert.ok(classes.has("is-readable"));
    assert.equal(frames.size, 0, "A completed reveal must not keep repainting.");
    const completedPaints = scene.paints;
    frame(scene.now + 42_000);
    assert.equal(scene.paints, completedPaints);

    Object.assign(rect, { width: 8000, height: 5000 });
    const beforeResize = canvas.style.transform;
    listeners.get("resize")();
    assert.ok(canvas.width * canvas.height <= 3840 * 2160);
    assert.equal(frames.size, 1, "Resizing wakes exactly one repaint after completion.");
    frame(scene.now);
    assert.notEqual(canvas.style.transform, beforeResize);
    assert.equal(scene.paints, completedPaints);
    assert.equal(frames.size, 0);

    frame(scene.now + 200);
    const closingAt = scene.now;
    move(300, 300);
    assert.equal(frames.size, 1, "Pointer movement wakes the completed mask to shrink it.");
    frame(scene.now + 300);
    assert.ok(opacity() > 0.1 && opacity() < 1);
    frame(closingAt + 1_500);
    move(400, 300);
    const nextReveal = scene.now + conceptIdle;
    frame(closingAt + conceptClose - 1);
    assert.ok(classes.has("is-revealing"), "The sheet should close over the full five seconds.");
    frame(closingAt + conceptClose);
    assert.equal(frames.size, 0, "The reset animation must also settle.");
    assert.equal(classes.size, 0);
    assert.equal(properties.size, 0);
    assert.equal(scene.paints, completedPaints);

    idleUntil(nextReveal);
    frame(nextReveal + 6_000);
    const midway = opacity();
    assert.ok(midway < 1 && midway > 0.1);
    move(600, 400);
    frame(scene.now);
    assert.equal(opacity(), midway, "An interrupted reveal must not jump to the fully faded state.");
    frame(scene.now + 300);
    assert.ok(opacity() > midway && opacity() < 1);
    listeners.get("keydown")({ key: "Escape", target: sheet });
    frame(scene.now + conceptClose);
    assert.equal(properties.size, 0);
    assert.equal(frames.size, 0);
    assert.equal(scene.paints, completedPaints);
});

test("3.5 seconds of stillness reverses the closing tear at its original position and speed", () => {
    const scene = conceptScene();
    const { move, idleUntil, frame, canvas, opacity, timers, frames, classes } = scene;
    move(30, 40);
    idleUntil(conceptIdle);
    frame(conceptIdle + conceptDuration);
    const fullyOpen = canvas.style.transform;
    const start = scene.now;
    move(500, 600);
    frame(start + 3_499);
    const before = opacity();
    frame(start + 3_500);
    const atTurn = opacity();
    assert.ok(Math.abs(atTurn - before) < 0.001, "The opening must not jump on reversal.");
    assert.equal(atTurn, 0.8453, "The closing curve has 9% progress left at 3.5 seconds.");
    frame(start + 4_000);
    assert.ok(opacity() < atTurn);
    assert.equal(timers.size, 0, "A reversal must not leave a second two-minute trigger.");
    frame(start + 3_500 + 0.91 * conceptDuration);
    assert.equal(canvas.style.transform, fullyOpen);
    assert.ok(classes.has("is-readable"));
    assert.equal(frames.size, 0);
});

test("further movement restarts only the quiet period and explicit dismissal cancels it", () => {
    const scene = conceptScene();
    const { move, idleUntil, frame, listeners, classes, opacity, frames } = scene;
    move(30, 40);
    idleUntil(conceptIdle);
    frame(conceptIdle + conceptDuration / 2);
    const start = scene.now;
    move(500, 600);
    frame(start + 500);
    move(600, 700);
    frame(start + 3_500);
    const firstDeadline = opacity();
    frame(start + 4_000);
    assert.ok(opacity() > firstDeadline, "The first deadline was cancelled.");
    const secondDeadline = opacity();
    frame(start + 4_500);
    assert.ok(opacity() < secondDeadline, "The new deadline reversed the partial close.");
    move(700, 800);
    listeners.get("mouseleave")({ target: {} });
    frame(scene.now + conceptClose);
    assert.equal(classes.size, 0);
    assert.equal(frames.size, 0);
});

test("approaching the mailbox and submitting on blur keep the drawing visible", () => {
    const mailbox = {
        getBoundingClientRect: () => ({ left: 800, right: 940, top: 380, bottom: 440 }),
        closest: selector => selector.includes(".concept-mailbox"),
    };
    const iframe = { closest: selector => selector.includes(".iframe-wrapper") };
    const scene = conceptScene(mailbox);
    const { move, idleUntil, frame, classes, listeners, elements, timers, root } = scene;
    const outside = elements[".mainFrame"];
    move(40, 40);
    idleUntil(conceptIdle);
    frame(conceptIdle + 6_000);
    listeners.get("mouseover")({ target: iframe });
    move(520, 260, iframe);
    move(516, 258);
    move(810, 390);
    move(890, 430);
    frame(conceptIdle + conceptDuration);
    assert.ok(classes.has("is-readable"), "The approach can begin before the animation finishes.");
    move(810, 390, mailbox);
    move(930, 430, mailbox);
    listeners.get("pointerdown")({ target: mailbox });
    listeners.get("keydown")({ key: "Enter", target: mailbox });
    root.activeElement = { closest: selector => selector.includes(".contact-surface input") };
    listeners.get("keydown")({ key: "@", target: root.activeElement });
    move(1300, 1100);
    listeners.get("pointerdown")({ target: outside });
    root.activeElement = null;
    elements[".contact-surface.is-busy"] = {};
    move(1800, 1100);
    frame(scene.now + 2_000);
    assert.ok(classes.has("is-readable"), "An outside pointerdown must allow blur to submit.");
    delete elements[".contact-surface.is-busy"];
    move(1900, 1100);
    frame(scene.now + 2_000);
    move(2000, 1200);
    frame(scene.now + 3_000);
    assert.equal(classes.size, 0, "Moving away closes the drawing after the thank-you.");
    assert.equal(timers.size, 1, "The next idle period is armed.");
    idleUntil(scene.now + conceptIdle - 3_000);
    frame(scene.now + conceptDuration);
    assert.ok(classes.has("is-readable"));
    move(1350, 840);
    move(1410, 890);
    frame(scene.now + 2_000);
    move(1510, 990);
    frame(scene.now + 3_000);
    assert.equal(classes.size, 0, "Reversing direction mid-approach dismisses the drawing.");
    idleUntil(scene.now + conceptIdle - 3_000);
    frame(scene.now + conceptDuration);
    let stopped = false;
    listeners.get("keydown")({ key: "Escape", target: mailbox, stopPropagation() { stopped = true; } });
    frame(scene.now + conceptClose);
    assert.equal(stopped, true);
    assert.equal(classes.size, 0, "Escape closes the drawing when no field is active.");
});
