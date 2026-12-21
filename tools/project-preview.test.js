import test from "node:test";
import assert from "node:assert/strict";
import {
    DEFAULT_PORTFOLIO_URL,
    PAR_SEEKER_LEGACY_NAME,
    PAR_SEEKER_NAME,
    sanitizeProjectUrl,
    sanitizeProjectUrls,
    getProjectIconUrl,
    getMobilePreviewLayout,
    findDefaultPortfolioProjectIndex,
    findProjectIndexFromLink,
    createIframeRotators,
} from "./project-preview.js";
import { getProjectThumbnail, getProjectThumbnailOrientation } from "./project-thumbnails.js";
import { getProjectEntrySource, tagGalleryProjectUrl } from "./project-source.js";

test("preview covers resolve page icons separately from project thumbnails", () => {
    assert.equal(getProjectIconUrl(DEFAULT_PORTFOLIO_URL), "/resources/project-icons/portfolio.ico");
    assert.equal(getProjectIconUrl("https://hrjlhy.com/3D-map/index.html?utm_source=resume"),
        "/resources/project-icons/3d-map.png");
    assert.equal(getProjectIconUrl("https://www.parseeker.com/"), "/resources/project-icons/par-seeker.png");
    assert.equal(getProjectIconUrl("https://example.org/sample?a=b#top"), "https://example.org/favicon.ico");
    assert.equal(getProjectIconUrl("https://www.hrjlhy.com/file.pdf"), "/resources/favicon.png");
    assert.equal(getProjectIconUrl("javascript:alert(1)"), "");
});

test("project links carry the gallery source without losing query parameters or fragments", () => {
    const tagged = tagGalleryProjectUrl("/demo?file=a%26b&utm_source=old#page=3", "https://example.com/");
    const url = new URL(tagged);
    assert.equal(url.pathname, "/demo");
    assert.equal(url.searchParams.get("file"), "a&b");
    assert.deepEqual(url.searchParams.getAll("utm_source"), ["hrjlhy.com"]);
    assert.equal(url.hash, "#page=3");
    assert.equal(tagGalleryProjectUrl(tagged), tagged);
    assert.equal(tagGalleryProjectUrl("javascript:alert(1)"), "");
});

test("shared projects use a source tag, a referrer domain, or Direct", () => {
    assert.equal(getProjectEntrySource(new URLSearchParams("utm_source=Resume"), "https://www.google.com/search"), "resume");
    assert.equal(getProjectEntrySource(new URLSearchParams(), "https://www.google.com/search"), "google.com");
    assert.equal(getProjectEntrySource(new URLSearchParams("utm_source=https://invalid.example"), ""), "direct");
});

test("mobile previews distinguish documents and phone projects from regular web apps", () => {
    assert.equal(getMobilePreviewLayout("Portfolio", "https://drive.google.com/file/d/example/preview"), "portrait");
    assert.equal(getMobilePreviewLayout("Deck", "https://docs.google.com/presentation/d/example/embed"), "portrait");
    assert.equal(getMobilePreviewLayout("Tool", "https://example.com/view?format=pdf"), "landscape");
    assert.equal(getMobilePreviewLayout("App (MOBILE)", "https://example.com/app"), "portrait");
});

test("Par Seeker keeps its portrait preview, thumbnail and share links across the rename", () => {
    for (const name of [PAR_SEEKER_LEGACY_NAME, PAR_SEEKER_NAME]) {
        const project = { name };
        assert.equal(getMobilePreviewLayout(name, "https://example.com/app"), "portrait");
        assert.equal(getProjectThumbnailOrientation(project), "portrait");
        assert.equal(getProjectThumbnail(project), "/resources/project-thumbnails/par-seeker-mobile.webp");
        for (const link of [PAR_SEEKER_LEGACY_NAME, PAR_SEEKER_NAME, "par-seeker-mobile", "par-seeker-social-golf-platform"]) {
            assert.equal(findProjectIndexFromLink([{ name: "Par Seeker Demo" }, project], link), 1);
        }
    }
});

function createClock() {
    let now = 0;
    let id = 0;
    const timers = new Map();
    return {
        timers,
        setTimeout(callback, delay) {
            const timer = ++id;
            timers.set(timer, { callback, due: now + delay });
            return timer;
        },
        clearTimeout(timer) {
            timers.delete(timer);
        },
        advance(delta) {
            const end = now + delta;
            for (;;) {
                const next = [...timers.entries()]
                    .filter(([, timer]) => timer.due <= end)
                    .sort((a, b) => a[1].due - b[1].due)[0];
                if (!next) break;
                const [timerId, timer] = next;
                timers.delete(timerId);
                now = timer.due;
                timer.callback();
            }
            now = end;
        },
    };
}

function createIframe(initialUrl = "https://example.com/one") {
    const listeners = new Map();
    let src = initialUrl;
    return {
        isConnected: true,
        dataset: {},
        navigations: [],
        listeners,
        get src() { return src; },
        set src(value) {
            src = value;
            this.navigations.push(value);
        },
        getAttribute(name) { return name === "src" ? src : null; },
        addEventListener(name, listener) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(listener);
        },
        removeEventListener(name, listener) {
            listeners.get(name)?.delete(listener);
        },
        dispatch(name) {
            for (const listener of [...(listeners.get(name) || [])]) listener();
        },
    };
}

const URLS = ["https://example.com/one", "https://example.com/two"];

function setup() {
    const clock = createClock();
    const rotators = createIframeRotators({
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        random: () => 0,
        baseUrl: "https://example.com/",
    });
    return { clock, rotators };
}

test("preview URLs allow HTTP(S), resolve relative paths, and reject executable schemes", () => {
    assert.equal(sanitizeProjectUrl("/demo", "http://localhost:5173"), "http://localhost:5173/demo");
    assert.equal(sanitizeProjectUrl("https://example.com/a b"), "https://example.com/a%20b");
    for (const invalid of ["javascript:alert(1)", "data:text/html,hi", "file:///secret", "about:blank", "", null, 42]) {
        assert.equal(sanitizeProjectUrl(invalid), "about:blank");
    }
    assert.deepEqual(
        sanitizeProjectUrls(["/one", "/one", "javascript:bad()", "/two"], "https://example.com"),
        URLS,
    );
});

test("default preview follows the matching URL after records are reordered or inserted", () => {
    const portfolio = { name: "Portfolio", URLs: [DEFAULT_PORTFOLIO_URL + "?print=1#top"] };
    const other = { name: "Other", URLs: ["https://www.hrjlhy.com/smzdm.html"] };
    assert.equal(findDefaultPortfolioProjectIndex([other, portfolio]), 1);
    assert.equal(findDefaultPortfolioProjectIndex([portfolio, other]), 0);
    assert.equal(findDefaultPortfolioProjectIndex([other, {}, portfolio]), 2);
    assert.equal(findDefaultPortfolioProjectIndex([other]), -1);
    assert.equal(findDefaultPortfolioProjectIndex(null), -1);
    assert.equal(findDefaultPortfolioProjectIndex([portfolio], "javascript:bad()"), -1);
});

test("reattaching a loaded iframe leaves one schedule and one set of event handlers", () => {
    const { clock, rotators } = setup();
    const iframe = createIframe();
    rotators.attach(iframe, URLS, 4000, 0);
    rotators.attach(iframe, URLS, 4000, 0);
    assert.equal(rotators.size, 1);
    assert.equal(clock.timers.size, 1);
    for (const listeners of iframe.listeners.values()) assert.equal(listeners.size, 1);

    clock.advance(4000);
    assert.deepEqual(iframe.navigations, [URLS[1]]);
    assert.equal(clock.timers.size, 1);
    clock.advance(4000);
    assert.deepEqual(iframe.navigations, [URLS[1], URLS[0]]);
});

test("hover, keyboard focus, and visibility pause navigation without creating duplicate timers", () => {
    const { clock, rotators } = setup();
    const iframe = createIframe();
    rotators.attach(iframe, URLS, 1000, 0);
    iframe.dispatch("mouseenter");
    clock.advance(5000);
    assert.deepEqual(iframe.navigations, []);

    rotators.setActive(false);
    iframe.dispatch("mouseleave");
    assert.equal(clock.timers.size, 0);
    rotators.setActive(true);
    rotators.setActive(true);
    assert.equal(clock.timers.size, 1);

    iframe.dispatch("focusin");
    clock.advance(5000);
    assert.deepEqual(iframe.navigations, []);
    iframe.dispatch("focusout");
    clock.advance(1000);
    assert.deepEqual(iframe.navigations, [URLS[1]]);

    rotators.setActive(false, iframe);
    clock.advance(5000);
    assert.equal(iframe.navigations.length, 1);
    rotators.setActive(true, iframe);
    clock.advance(1000);
    assert.deepEqual(iframe.navigations, [URLS[1], URLS[0]]);
});

test("clear removes callbacks so old mouse events cannot restart a discarded preview", () => {
    const { clock, rotators } = setup();
    const iframe = createIframe();
    rotators.attach(iframe, URLS, 1000, 0);
    rotators.clear();
    assert.equal(rotators.size, 0);
    assert.equal(clock.timers.size, 0);
    for (const listeners of iframe.listeners.values()) assert.equal(listeners.size, 0);
    iframe.dispatch("mouseleave");
    iframe.dispatch("focusout");
    clock.advance(10_000);
    assert.deepEqual(iframe.navigations, []);
    assert.equal(clock.timers.size, 0);
});

test("removed iframe detaches rather than navigating in a timer", () => {
    const { clock, rotators } = setup();
    const iframe = createIframe();
    rotators.attach(iframe, URLS, 1000, 0);
    iframe.isConnected = false;
    clock.advance(1000);
    assert.equal(rotators.size, 0);
    assert.equal(clock.timers.size, 0);
    assert.deepEqual(iframe.navigations, []);
});

test("rotators reject unsafe URLs even when called without pre-filtering", () => {
    const { clock, rotators } = setup();
    const iframe = createIframe();
    assert.equal(rotators.attach(iframe, [URLS[0], "javascript:bad()"], 1000, 0), false);
    assert.equal(clock.timers.size, 0);

    rotators.attach(iframe, [URLS[0], "data:text/html,bad", URLS[1]], 1000, 0);
    clock.advance(2000);
    assert.deepEqual(iframe.navigations, [URLS[1], URLS[0]]);
});
