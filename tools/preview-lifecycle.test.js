import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createProjectBubbleMotion } from "./project-bubble-transition.js";

test("the project bubble travels at its original speed and slows at the rebound", () => {
    const motion = createProjectBubbleMotion();
    const state = { x: 0, y: 0, vx: 0, vy: 0 };
    const target = { x: 300, y: -300 };
    motion.retarget(state, target.x, target.y);

    motion.advance(state, target, 0.18);
    assert(state.x >= 270 && -state.y >= 270, "The bubble must travel at least 90% of the way in its old approach time.");

    motion.advance(state, target, 0.12);
    const overshoot = state.x - target.x;
    assert(overshoot >= 7.5 && overshoot <= 9, "Horizontal rebound stays around two thirds of the old overshoot.");

    motion.advance(state, target, 0.2);
    assert(state.x - target.x > overshoot / 2, "The bubble must still be returning after one old rebound would have finished.");
    motion.advance(state, target, 0.15);
    assert(state.x - target.x < overshoot / 2, "Only the rebound takes longer.");

    assert(motion.advance(state, target, 1));
    assert.deepEqual(state, { ...target, vx: 0, vy: 0 });
});

// Exercise the actual DOM handlers with a small DOM/clock harness. Keeping these
// functions together here avoids importing WebGPU or starting a browser/server.
const source = readFileSync(new URL("../interaction.js", import.meta.url), "utf8");
function section(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `Missing preview handler: ${start}`);
    return source.slice(from, to);
}
const handlers = [
    section("    const setWrappersPointerEvents", "    function showAndLoadIframe("),
    section("    async function openSelectedCard(", "    function activateOtherWrappersAfterPicked("),
    section("    const openProjectShowcase =", "    const bindIframeEvents ="),
    section('    document.addEventListener("keydown", async (event) => {', "    const applyStackVars"),
    section("    const PROJECT_RIPPLE_DURATION =", "    function setShowcaseYear("),
    section("    let cancelProjectRipple =", "    function renderSingleProjectInIframes("),
    section("    let pickedExpandToken =", "    function escapeAttr("),
].join("\n");

function classes(...initial) {
    const values = new Set(initial);
    return {
        add(...names) { names.forEach((name) => values.add(name)); },
        remove(...names) { names.forEach((name) => values.delete(name)); },
        toggle(name, enabled) { if (enabled) values.add(name); else values.delete(name); },
        contains(name) { return values.has(name); },
    };
}

function wrapper() {
    const iframe = { classList: classes() };
    return Object.assign(new EventTarget(), {
        classList: classes(),
        isConnected: true,
        style: { removeProperty(name) { delete this[name]; } },
        querySelector() { return iframe; },
        finishAnimation(animationName) {
            this.dispatchEvent(Object.assign(new Event("animationend"), { animationName }));
        },
        offsetWidth: 100,
    });
}

function createHarness(count = 1) {
    let time = 0;
    let timerId = 0;
    const timers = new Map();
    const callbacks = new Map();
    const app = {
        wrappers: Array.from({ length: count }, wrapper),
        showcase: {
            classList: classes(),
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
            style: { setProperty() {}, removeProperty() {} },
        },
        loaded: [],
        trackedPreviews: [],
        wentBack: 0,
        defaultCancelled: false,
    };
    function schedule(callback, delay) {
        timers.set(++timerId, { callback, due: time + delay });
        return timerId;
    }
    const cancel = (id) => timers.delete(id);
    const container = {
        classList: classes(),
        contains(item) { return app.wrappers.includes(item); },
        querySelector(selector) {
            assert.equal(selector, ".flip-card:is(.is-turning, .is-covering)");
            return app.wrappers.find(item => item.classList.contains("is-turning") || item.classList.contains("is-covering"));
        },
        querySelectorAll(selector) {
            return selector.includes("is-picked-wrapper")
                ? app.wrappers.filter((item) => item.classList.contains("is-picked-wrapper"))
                : app.wrappers;
        },
    };
    const document = {
        addEventListener(name, callback) { callbacks.set(name, callback); },
        querySelector(selector) {
            if (selector === "div.projectShowcase") return app.showcase;
            if (selector.startsWith("#project-ripple")) return { setAttribute() {} };
            if (selector.includes("project-back-button")) return null;
            return container;
        },
        querySelectorAll() { return app.wrappers; },
    };
    const environment = {
        document,
        mobileMedia: { matches: false },
        window: { setTimeout: schedule },
        clearTimeout: cancel,
        sleep: (delay) => new Promise((resolve) => schedule(resolve, delay)),
        requestAnimationFrame: (callback) => schedule(() => callback(time), 16),
        cancelAnimationFrame: cancel,
        performance: { now: () => time },
        matchMedia: () => ({ matches: false }),
        setTimelineParallaxPaused(paused) { app.parallaxPaused = paused; },
        ensureProjectRippleFilter() {},
        getYearTheme: () => ({ "--year-rgb": "255 0 0" }),
        setShowcaseYear(year) { app.year = year; },
        clearPinnedProjectUrl() {},
        recordTrackedPreview(item) { app.trackedPreviews.push(item); },
        applyStackVars() {},
        updateDashboardFromWrapper() {},
        updateDashboardFromFirstWrapper() {},
        clearIframeHoverProjectList() {},
        clearProjectListChecked() {},
        startIframeModeTransition() {},
        expandAllIframeWrappers() {},
        loadIframe(item) { app.loaded.push(item); },
        showAndLoadIframe(item) { if (item.isConnected) app.loaded.push(item); },
        cancelDefaultAutoOpen() { app.defaultCancelled = true; },
        async goBackToAllProjects() { app.wentBack++; },
    };
    const names = Object.keys(environment);
    const api = new Function(...names, `
        let animating = false;
        let openingId = 0;
        let previewAnimationCleanup = null;
        let visitPreview = null;
        function trackDesktopPreview(item) {
            visitPreview = item;
            recordTrackedPreview(item);
        }
        const iframes = document.querySelector(".iframes");
        const projectShowcase = document.querySelector("div.projectShowcase");
        ${handlers}
        return { closeProjectShowcase, openSelectedCard, openProjectShowcase,
            clearPickedAutoOpen, scheduleProjectFlip, trackDesktopPreview };
    `)(...Object.values(environment));

    return {
        app,
        api,
        async advance(milliseconds) {
            const end = time + milliseconds;
            for (;;) {
                const next = [...timers.entries()]
                    .filter(([, timer]) => timer.due <= end)
                    .sort((a, b) => a[1].due - b[1].due)[0];
                if (!next) break;
                const [id, timer] = next;
                timers.delete(id);
                time = timer.due;
                timer.callback();
                await Promise.resolve();
                await Promise.resolve();
            }
            time = end;
            await Promise.resolve();
        },
        escape() {
            return callbacks.get("keydown")({ key: "Escape", preventDefault() {} });
        },
        replaceWrappers(next) {
            app.wrappers.forEach((item) => { item.isConnected = false; });
            app.wrappers = next;
        },
    };
}

const listClick = { clientX: 42, clientY: 66, target: { closest: () => null } };

test("an old close cannot close a new project's preview or retain its input lock", async () => {
    const harness = createHarness();
    const { app, api } = harness;
    app.showcase.classList.add("active");
    const oldWrapper = app.wrappers[0];
    api.trackDesktopPreview(oldWrapper);
    const closing = api.closeProjectShowcase();
    const nextWrapper = wrapper();
    harness.replaceWrappers([nextWrapper]);
    api.trackDesktopPreview(nextWrapper);
    const opening = api.openSelectedCard(nextWrapper);
    assert.equal(oldWrapper.style.pointerEvents, "initial");

    nextWrapper.finishAnimation("previewFlipOpen");
    await harness.advance(2000);
    await Promise.all([closing, opening]);
    assert.equal(app.showcase.classList.contains("active"), true);
    assert.equal(nextWrapper.classList.contains("effect-ready"), true);
    assert.deepEqual(app.loaded, [nextWrapper]);
    assert.deepEqual(app.trackedPreviews, [oldWrapper, null, nextWrapper]);
});

test("CSS turns release input on the final axis and recover when interrupted", async () => {
    const harness = createHarness();
    const { app, api } = harness;
    const [card] = app.wrappers;
    card.classList.add("flip-card");
    const opening = api.openSelectedCard(card);
    card.finishAnimation("previewSpinOpen");
    assert(card.classList.contains("is-turning"));
    assert(app.parallaxPaused);
    await harness.escape();
    await opening;
    assert(!card.classList.contains("is-turning"));
    assert(!card.classList.contains("active"));
    assert(!app.parallaxPaused);

    const reopening = api.openSelectedCard(card);
    // The browser can deliver the previous turn's cancellation a frame late.
    card.dispatchEvent(Object.assign(new Event("animationcancel"), { animationName: "previewFlipOpen" }));
    assert(card.classList.contains("is-turning"));
    card.finishAnimation("previewFlipOpen");
    await reopening;
    assert(card.classList.contains("active"));
    assert(!card.classList.contains("is-turning"));
    const closing = api.closeProjectShowcase();
    assert(card.classList.contains("is-covering"));
    assert(!card.classList.contains("is-turning"));
    card.finishAnimation("cardContentOut");
    assert(!card.classList.contains("is-covering"));
    assert(card.classList.contains("is-turning"));
    card.finishAnimation("previewFlipClosed");
    assert(card.classList.contains("is-closing"));
    assert(app.parallaxPaused);
    card.finishAnimation("previewSpinClosed");
    await closing;
    assert(!card.classList.contains("active"));
    assert(!card.classList.contains("is-closing"));
    assert(!app.parallaxPaused);
});

test("cancelling the cover fade prevents a late close from starting a turn", async () => {
    const { app, api, escape } = createHarness();
    const [card] = app.wrappers;
    card.classList.add("flip-card", "active");
    app.showcase.classList.add("active");
    const closing = api.closeProjectShowcase();
    await escape();
    await closing;
    card.finishAnimation("cardContentOut");
    for (const state of ["is-covering", "is-turning", "active"]) assert(!card.classList.contains(state));
    assert(!app.parallaxPaused);
});

test("closing during gallery opening takes over and blocks old deferred loads", async () => {
    const harness = createHarness(3);
    const { app, api } = harness;
    const opening = api.openProjectShowcase();
    await harness.advance(60);
    const closing = api.closeProjectShowcase();
    await harness.advance(3000);
    await Promise.all([opening, closing]);

    assert.equal(app.showcase.classList.contains("active"), false);
    assert.deepEqual(app.loaded, []);
    for (const item of app.wrappers) {
        assert.equal(item.style.pointerEvents, "initial");
        assert.equal(item.classList.contains("active"), false);
    }
});

test("a superseded close does not cancel a newly scheduled auto-open", async () => {
    const harness = createHarness();
    const { app, api } = harness;
    app.showcase.classList.add("active");
    const closing = api.closeProjectShowcase();
    await harness.advance(60);
    const nextWrapper = wrapper();
    harness.replaceWrappers([nextWrapper]);
    api.clearPickedAutoOpen();
    api.scheduleProjectFlip(nextWrapper, "2026", listClick);

    await harness.advance(2000);
    await closing;
    assert.equal(app.showcase.classList.contains("active"), true);
    assert.deepEqual(app.loaded, [nextWrapper]);
});

test("the back changes color and the ripple ends before the requested iframe loads", async () => {
    const harness = createHarness();
    const { app, api } = harness;
    const card = app.wrappers[0];
    api.scheduleProjectFlip(card, "2026", listClick);
    assert.equal(app.year, "all");
    await harness.advance(600);
    assert.equal(app.year, "2026");
    assert(app.showcase.classList.contains("is-rippling"));
    assert(!card.classList.contains("active"));
    assert.deepEqual(app.loaded, []);
    await harness.advance(600);
    assert(!app.showcase.classList.contains("is-rippling"));
    assert(!app.showcase.classList.contains("year-color-rippling"));
    assert.deepEqual(app.loaded, []);
    await harness.advance(16);
    assert.deepEqual(app.loaded, [card]);
    assert(card.classList.contains("active"));
});

test("Escape cancels pending auto-open on the unfiltered single-preview page", async () => {
    const harness = createHarness();
    const { app, api } = harness;
    api.scheduleProjectFlip(app.wrappers[0], "2026", listClick);
    await harness.advance(200);
    await harness.escape();
    await harness.advance(2000);

    assert.equal(app.defaultCancelled, true);
    assert(!app.showcase.classList.contains("is-rippling"));
    assert(!app.wrappers[0].classList.contains("is-preparing"));
    assert.equal(app.showcase.classList.contains("active"), false);
    assert.equal(app.wentBack, 0);
    assert.deepEqual(app.loaded, []);
});

test("switching projects before the first flip loads only the latest selection", async () => {
    const harness = createHarness(2);
    const { app, api } = harness;
    const [first, second] = app.wrappers;
    api.scheduleProjectFlip(first, "2025", listClick);
    // The previous ripple just finished, but its next frame has not run yet.
    await harness.advance(1200);
    api.clearPickedAutoOpen();
    api.scheduleProjectFlip(second, "2026", listClick);
    await harness.advance(1500);
    assert.deepEqual(app.loaded, [second]);
    assert.equal(app.year, "2026");
    assert(!first.classList.contains("is-preparing"));
    assert(!first.classList.contains("active"));
});

test("replacing preview content cancels gallery work and releases the previous wrappers", async () => {
    const harness = createHarness(2);
    const { app, api } = harness;
    const oldWrappers = [...app.wrappers];
    const opening = api.openProjectShowcase();
    api.clearPickedAutoOpen();
    harness.replaceWrappers([wrapper()]);
    await harness.advance(3000);
    await opening;
    assert.deepEqual(app.loaded, []);
    for (const item of oldWrappers) assert.equal(item.style.pointerEvents, "initial");
});
