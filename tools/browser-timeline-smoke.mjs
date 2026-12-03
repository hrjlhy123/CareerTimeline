import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { chromium } from "playwright";
import { build } from "vite";
import { WebSocketServer } from "ws";
import { TIMELINE_CONFIG } from "../timeline.config.js";
import { createAnalyticsRouter } from "./analytics-router.js";
import { attachProjectSocket } from "./project-protocol.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const buildPrefix = path.resolve(root, "node_modules", ".timeline-browser-");
const output = await mkdtemp(buildPrefix);
const phone = {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
};
const { startYear, endYear } = TIMELINE_CONFIG;
const projects = Array.from({ length: endYear - startYear + 1 }, (_, index) => {
    const year = startYear + index;
    return {
        name: `Sample project ${year}`,
        year,
        URLs: ["/fixture-preview"],
        dashboardKey: `${year}::Sample project ${year}`,
        architecture: {
            architectureAvailable: true,
            architectureMermaidPreview: `flowchart LR\n A["Frontend ${year}"] --> B["Backend"]`,
        },
    };
});
const longProjectTitle = "A long mobile project title stays completely visible in its preview pane";
const longProjectName = longProjectTitle + " (mobile)";
const bubblePreviewPath = "/fixture-preview?project=bubble";
for (const name of ["WebGPU 3D GIS Dashboard", "Par Seeker", longProjectName]) {
    projects.push({
        ...projects.at(-1),
        name,
        URLs: [name === longProjectName ? bubblePreviewPath : "/fixture-preview"],
        dashboardKey: `${endYear}::${name}`,
    });
}

const app = express();
const analyticsEvents = [];
const analyticsPeriods = [];
const visitorVisits = [];
const visitorDurations = [];
const testPassword = randomUUID();
const visitorIp = "8.8.4.4";
const visitor = {
    ip: visitorIp, visits: 6, lastSeenAt: "2026-05-31T13:00:00Z", blocked: false,
    location: { city: "Seattle", country: "United States", latitude: 47.61, longitude: -122.33 },
    devices: ["mobile", "desktop"], activeSeconds: 70, lastVisitSeconds: 25, timedVisits: 5,
};
const historyDeletions = [];
app.use("/ws/analytics", createAnalyticsRouter({
    password: testPassword,
    clientIp: () => "1.1.1.1",
    visitors: {
        async recordVisit(ip, details) { visitorVisits.push({ ip, ...details }); },
        async recordDuration(ip, visitId, visibleSeconds) { visitorDurations.push({ ip, visitId, visibleSeconds }); },
        async list({ status, search }) {
            const rows = [visitor].filter((row) =>
                (status === "all" || (status === "blocked") === row.blocked) &&
                (row.visits || row.blocked) &&
                (!search || search.toLowerCase() === "seattle" || search === row.ip));
            return {
                rows, total: rows.length, pageSize: 15, geoConfigured: true,
                places: visitor.visits && rows.length ? [{ ...visitor.location, visits: visitor.visits, addresses: 1 }] : [],
            };
        },
        async setBlocked(ip, blocked) {
            assert.equal(ip, visitorIp);
            visitor.blocked = blocked;
        },
        async deleteHistory(selection) {
            historyDeletions.push(selection);
            const removed = selection.ip ? visitor.visits : 2;
            visitor.visits -= removed;
            return removed;
        },
    },
    store: {
        async record(event) {
            analyticsEvents.push(event);
            return true;
        },
        async stats(period) {
            analyticsPeriods.push(period);
            return {
                totalVisits: 12,
                totalProjectViews: 4,
                series: [
                    { bucket: "2026-01-01T00:00:00Z", visits: 5, projectViews: 1 },
                    { bucket: "2026-01-02T00:00:00Z", visits: 7, projectViews: 3 },
                ],
                projects: [{ name: projects[0].name, year: startYear, views: 4 }],
            };
        },
    },
}));
app.get("/fixture-preview", (_request, response) => response.send("<h1>Sample project preview</h1>"));
app.use(express.static(output));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (socket) => attachProjectSocket(socket, async (year) =>
    year === null ? projects : projects.filter((project) => project.year === year)
));

async function openPage(browser, origin, route, options) {
    const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
        ...options,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:\/\//, (request) =>
        new URL(request.request().url()).origin === origin ? request.continue() : request.abort()
    );
    await page.goto(origin + route, { waitUntil: "domcontentloaded" });
    return { page, errors };
}

async function verifyGpuGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?modern");
    const warnings = [];
    page.on("console", (message) => {
        if (message.type() === "warning") warnings.push(message.text());
    });
    try {
        // Genuine neutral input cancels the optional default preview without
        // depending on a year-filter control or adding anything to the UI.
        await page.keyboard.press("Shift");
        await page.waitForFunction((count) =>
            document.querySelectorAll(".hotzone-list > li[data-year]").length === count,
        projects.length);
        const labels = page.locator(".timeList.is-ready > li[data-year]");
        await labels.first().waitFor({ state: "attached", timeout: 15000 });
        assert.equal(await labels.count(), 9, "The WebGPU renderer must initialize all nine slots");
        assert.equal(await page.locator("html.no-webgpu").count(), 0);
        assert.equal(await page.getByRole("button", { name: "All years", exact: true }).count(), 0);
        const canvas = page.locator("canvas.timelineBelt");
        assert(await canvas.isVisible());
        if (endYear - startYear >= 2) {
            const visibleYears = await labels.evaluateAll((items) => items
                .filter((item) => Number(item.style.opacity) > 0.01)
                .map((item) => {
                    const { top, height } = item.getBoundingClientRect();
                    return { year: Number(item.dataset.year), y: top + height / 2 };
                })
                .sort((first, second) => first.y - second.y)
                .map(({ year }) => year));
            const firstRecentYear = visibleYears.indexOf(endYear - 2);
            assert(firstRecentYear >= 0, "The first recent year must be visible on the front of the belt");
            assert.deepEqual(visibleYears.slice(firstRecentYear, firstRecentYear + 3), [endYear - 2, endYear - 1, endYear]);
            if (endYear - startYear >= 4) {
                assert.deepEqual(visibleYears, [endYear - 3, endYear - 2, endYear - 1, endYear, startYear]);
            }
        }
        const initialTransforms = await labels.evaluateAll((items) => items.map((item) => item.style.transform));
        const bounds = await canvas.boundingBox();
        const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const wheelTarget = await page.evaluate(({ x, y }) =>
            document.elementFromPoint(x, y)?.outerHTML.split(">")[0], point
        );
        await page.mouse.move(point.x, point.y);
        await page.mouse.wheel(0, -90);
        try {
            await page.waitForFunction((before) =>
                [...document.querySelectorAll(".timeList > li")].some((item, index) =>
                    item.style.transform !== before[index]
                ), initialTransforms, { timeout: 6000 }
            );
        } catch (error) {
            throw new Error(`The timeline did not scroll. Wheel target: ${wheelTarget}. ${warnings.join(" ")}`, { cause: error });
        }

        // Let an actual pointer hit the face of a visible board while the belt
        // may still have inertia, instead of waiting for a static bounding box.
        const board = await labels.evaluateAll((items) => {
            for (const item of items) {
                if (Number(item.style.opacity) < 0.95) continue;
                const box = item.getBoundingClientRect();
                const x = box.x + box.width / 2;
                const y = box.y + box.height / 2;
                if (item.contains(document.elementFromPoint(x, y))) return { x, y, year: item.dataset.year };
            }
            return null;
        });
        assert(board, "A front-facing year must be reachable by pointer");
        await page.mouse.click(board.x, board.y);
        const expectedCount = projects.filter((project) => project.year === Number(board.year)).length;
        await page.waitForFunction(({ year, count }) => {
            const projects = document.querySelectorAll(".hotzone-list > li[data-year]");
            return projects.length === count && [...projects].every((project) => project.dataset.year === year);
        }, { year: board.year, count: expectedCount });
        await page.getByRole("button", { name: `Open project: Sample project ${board.year}`, exact: true }).waitFor();
        assert.deepEqual(errors, []);
        console.log("WebGPU timeline renders, scrolls, and filters projects through WebSocket.");
    } finally {
        await page.close();
    }
}

async function verifyFallbackGallery(browser, origin) {
    const priorEventCount = analyticsEvents.length;
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU");
    try {
        assert.equal(await page.locator("html.no-webgpu").count(), 1);
        await page.keyboard.press("Shift");
        await page.waitForFunction((count) =>
            document.querySelectorAll(".hotzone-list > li[data-year]").length === count,
        projects.length);
        assert.equal(await page.locator("canvas.timelineBelt").isVisible(), false);
        const renderedYears = await page.locator(".hotzone-list > li[data-year]")
            .evaluateAll((items) => items.map((item) => Number(item.dataset.year)).sort((a, b) => a - b));
        assert.deepEqual(renderedYears, projects.map((project) => project.year));

        const withThumbnail = page.getByRole("button", { name: "Open project: WebGPU 3D GIS Dashboard", exact: true });
        const popover = page.locator(".project-thumbnail-popover:not(.project-bubble-flight)");
        const thumbnail = popover.locator(".project-thumbnail");
        assert.equal(await popover.locator("img").count(), 0);
        await withThumbnail.hover();
        await popover.locator(".project-thumbnail.has-image").waitFor();
        assert.equal(await popover.getAttribute("data-orientation"), "landscape");
        const landscape = await thumbnail.boundingBox();
        assert(Math.abs(landscape.width - 67.5) < 1 && Math.abs(landscape.width / landscape.height - 1.5) < 0.02);
        await page.waitForFunction(() => {
            const row = document.querySelector('.hotzone-list [aria-label="Open project: WebGPU 3D GIS Dashboard"]');
            const popover = document.querySelector(".project-thumbnail-popover");
            const current = row.getBoundingClientRect();
            const bubble = popover.getBoundingClientRect();
            const center = current.top + current.height / 2;
            return bubble.left < current.right && bubble.right > current.left &&
                bubble.top <= center && bubble.bottom >= center;
        }, null, { timeout: 3000 });
        assert(await popover.evaluate((element) => {
            const bubble = element.getBoundingClientRect();
            return bubble.left >= 0 && bubble.top >= 0 && bubble.right <= window.innerWidth &&
                bubble.bottom <= window.innerHeight && getComputedStyle(element).pointerEvents === "auto";
        }));
        await page.mouse.move(0, 0);
        await popover.waitFor({ state: "hidden" });
        const parSeeker = page.getByRole("button", { name: "Open project: Par Seeker", exact: true });
        await parSeeker.hover();
        await popover.locator('.project-thumbnail.has-image img[src$="par-seeker-mobile.webp"]').waitFor();
        assert.equal(await popover.getAttribute("data-orientation"), "portrait");
        const portrait = await thumbnail.boundingBox();
        assert(portrait.height > landscape.height && Math.abs(portrait.width / portrait.height - 9 / 16) < 0.02);

        await page.mouse.move(0, 0);
        await popover.waitFor({ state: "hidden" });
        const longProject = page.getByRole("button", { name: `Open project: ${longProjectTitle}`, exact: true });
        assert.equal(await longProject.getAttribute("data-dashboard-key"), `${endYear}::${longProjectName}`);
        await longProject.hover();
        const title = popover.locator(".project-thumbnail-title");
        assert.equal(await title.textContent(), longProjectTitle);
        assert(await title.evaluate((element) => {
            const style = getComputedStyle(element);
            return element.getBoundingClientRect().height > parseFloat(style.lineHeight) * 2 &&
                element.scrollHeight === element.clientHeight;
        }));
        assert.equal(await thumbnail.locator("img").count(), 0);
        await page.keyboard.press("Escape");
        await popover.waitFor({ state: "hidden" });
        await page.mouse.move(0, 0);
        await page.keyboard.press("Tab");
        await withThumbnail.focus();
        await popover.waitFor();
        await withThumbnail.evaluate((item) => item.blur());

        const project = page.getByRole("button", { name: `Open project: Sample project ${startYear}`, exact: true });
        await project.hover();
        assert.equal(await thumbnail.isVisible(), true);
        await page.waitForLoadState("networkidle");
        assert.deepEqual(analyticsEvents.slice(priorEventCount), [{ type: "visit" }]);
        const viewRecorded = page.waitForResponse((response) =>
            new URL(response.url()).pathname === "/ws/analytics/events" &&
            response.request().postDataJSON()?.type === "project");
        await popover.click();
        assert.equal((await viewRecorded).status(), 204);
        assert.deepEqual(analyticsEvents.slice(priorEventCount), [
            { type: "visit" }, { type: "project", year: startYear, name: `Sample project ${startYear}` },
        ]);
        assert.deepEqual(errors, []);
        console.log("The complete project gallery remains available without WebGPU.");
    } catch (error) {
        const gallery = await page.evaluate(() => ({
            url: location.href,
            status: document.querySelector(".project-data-status [role=status]")?.textContent,
            projectCount: document.querySelectorAll(".hotzone-list > li[data-year]").length,
        }));
        throw new Error(`Fallback gallery failed: ${JSON.stringify({ ...gallery, errors })}`, { cause: error });
    } finally {
        await page.close();
    }
}

async function verifyProjectBubbleTracking(page, bubble) {
    const portraitProject = page.getByRole("button", { name: "Open project: Par Seeker", exact: true });
    const nextTitle = "WebGPU 3D GIS Dashboard";
    const nextProject = page.getByRole("button", { name: `Open project: ${nextTitle}`, exact: true });
    await portraitProject.hover();
    await page.waitForFunction((element) =>
        element.querySelector(".project-thumbnail-title").textContent === "Par Seeker" &&
        Number(getComputedStyle(element).opacity) >= 0.98, bubble);

    assert(await bubble.evaluate((element) => {
        const frame = element.getBoundingClientRect();
        const radius = Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius), frame.width / 2, frame.height / 2);
        const insideCorner = (x, y) => {
            const innerX = Math.min(Math.max(x, frame.left + radius), frame.right - radius);
            const innerY = Math.min(Math.max(y, frame.top + radius), frame.bottom - radius);
            return Math.hypot(x - innerX, y - innerY) <= radius - 4;
        };
        return [...element.querySelectorAll(".project-thumbnail, .project-thumbnail-title")].every((part) => {
            const { left, top, right, bottom } = part.getBoundingClientRect();
            return left - frame.left >= 19 && frame.right - right >= 19 &&
                top - frame.top >= 13 && frame.bottom - bottom >= 13 &&
                insideCorner(left, top) && insideCorner(left, bottom) &&
                insideCorner(right, top) && insideCorner(right, bottom);
        });
    }), "The portrait thumbnail and title must fit inside the rounded bubble with room around them.");

    const destination = await nextProject.locator(".project-label-text").evaluate((label, element) => {
        const rect = label.getBoundingClientRect();
        const x = rect.left + Math.min(12, rect.width / 2);
        const y = rect.top + rect.height / 2;
        return { x, y, coveredByBubble: element.contains(document.elementFromPoint(x, y)) };
    }, bubble);
    assert(destination.coveredByBubble, "The portrait bubble must overlap the neighboring project in this fixture.");

    const startY = await portraitProject.evaluate((project) => {
        const { top, height } = project.getBoundingClientRect();
        return top + height / 2;
    });
    await page.mouse.move(destination.x + 5, startY);
    await page.mouse.move(destination.x, destination.y, { steps: 2 });
    await page.waitForFunction(({ element, title }) =>
        element.matches(".project-thumbnail-popover.is-visible") &&
        element.querySelector(".project-thumbnail-title").textContent === title,
    { element: bubble, title: nextTitle });

    await page.mouse.move(0, 0);
    await page.locator(".project-thumbnail-popover").waitFor({ state: "hidden" });
}

async function verifyProjectBubbleFlight(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", { reducedMotion: "no-preference" });
    try {
        await page.keyboard.press("Shift");
        const originalBubble = await page.locator(".projectList > .project-cell-blob").elementHandle();
        const originalLook = await originalBubble.evaluate((element) => {
            const { background, boxShadow } = getComputedStyle(element);
            return { background, boxShadow };
        });
        await verifyProjectBubbleTracking(page, originalBubble);
        const project = page.getByRole("button", { name: `Open project: ${longProjectTitle}`, exact: true });
        const popover = page.locator(".project-thumbnail-popover:not(.project-bubble-flight)");
        await project.hover();
        const waitForVisibleBubble = () => page.waitForFunction(() => {
            const element = document.querySelector(".project-thumbnail-popover.is-visible:not(.project-bubble-flight)");
            return element && Number(getComputedStyle(element).opacity) >= 0.98;
        });
        await waitForVisibleBubble();
        assert.deepEqual(await popover.evaluate((element) => {
            const { background, boxShadow } = getComputedStyle(element);
            return { background, boxShadow };
        }), originalLook, "The hover preview must retain the original project bubble's background and shadow.");
        assert.match(await popover.evaluate((element) => getComputedStyle(element).transitionDuration), /0\.5s/);

        await popover.evaluate((element) => {
            element.addEventListener("transitionrun", (event) => {
                if (event.propertyName === "opacity" && !element.classList.contains("is-visible")) {
                    element.dataset.fadeOutStarted = "true";
                }
            });
        });
        await page.mouse.move(0, 0);
        await page.locator('.project-thumbnail-popover[data-fade-out-started="true"]').waitFor({ state: "attached", timeout: 3000 });
        await popover.waitFor({ state: "hidden" });

        await project.hover();
        await waitForVisibleBubble();
        const contentSelector = ".project-thumbnail, .project-thumbnail-title";
        const sourceSizes = await popover.locator(contentSelector).evaluateAll((parts) => parts.map((part) => {
            const { width, height } = part.getBoundingClientRect();
            return { width, height };
        }));
        const snapshot = await page.evaluateHandle(({ selector, originalBubble }) => {
            const result = {};
            const observer = new MutationObserver(() => {
                const element = document.querySelector(".project-bubble-flight");
                const wrapper = document.querySelector(".iframes > .iframe-wrapper.active");
                const animation = element?.getAnimations().find((item) => item.effect.getKeyframes().at(-1)?.width);
                if (!animation || !wrapper) return;
                observer.disconnect();

                const target = wrapper.getBoundingClientRect();
                const final = animation.effect.getKeyframes().at(-1);
                const matrix = new DOMMatrix(final.transform);
                const style = getComputedStyle(element);
                const landsOnCard = Math.abs(parseFloat(style.left) + matrix.m41 - target.left) < 1 &&
                    Math.abs(parseFloat(style.top) + matrix.m42 - target.top) < 1 &&
                    Math.abs(parseFloat(final.width) - target.width) < 1 &&
                    Math.abs(parseFloat(final.height) - target.height) < 1;

                animation.pause();
                animation.currentTime = animation.effect.getTiming().duration / 2;
                const frame = element.getBoundingClientRect();
                const [thumbnail, title] = [...element.querySelectorAll(selector)].map((part) => part.getBoundingClientRect());
                const centered = Math.abs((thumbnail.left + title.right) / 2 - (frame.left + frame.width / 2)) < 1 &&
                    [thumbnail, title].every((part) => Math.abs(part.top + part.height / 2 - (frame.top + frame.height / 2)) < 1);
                result.animation = animation;
                result.geometry = {
                    landsOnCard, centered,
                    reusedBubble: element === originalBubble && document.querySelectorAll(".project-cell-blob").length === 1,
                    sizes: [thumbnail, title].map(({ width, height }) => ({ width, height })),
                };
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
            return result;
        }, { selector: contentSelector, originalBubble });
        await Promise.all([
            page.waitForRequest((request) => request.isNavigationRequest() && request.url() === origin + bubblePreviewPath),
            popover.click(),
        ]);
        const geometry = await snapshot.evaluate((result) => result.geometry);
        assert(geometry, "Clicking the bubble must start its expansion animation.");
        assert(geometry.reusedBubble, "The animation must reuse the original project list bubble.");
        assert(geometry.landsOnCard, "The moving frame must land at the active preview card's final rectangle.");
        assert(geometry.centered, "The thumbnail and title must remain centered as the frame expands.");
        assert(geometry.sizes.every(({ width, height }, index) =>
            Math.abs(width - sourceSizes[index].width) < 1 && Math.abs(height - sourceSizes[index].height) < 1),
        "The thumbnail and title must retain their original dimensions during the transition.");
        const wrapper = page.locator(".iframes > .iframe-wrapper.active");
        assert.equal(await wrapper.evaluate((element) => getComputedStyle(element).visibility), "hidden",
            "The preview must be loading while the wrapper is hidden during the animation.");
        await snapshot.evaluate(({ animation }) => animation.play());
        await page.locator(".project-bubble-flight").waitFor({ state: "detached" });
        await wrapper.waitFor();
        assert(await originalBubble.evaluate((element) => element.isConnected), "The original bubble remains available for the next hover.");
        assert.match(await wrapper.getAttribute("class"), /\beffect-ready\b/);
        assert.equal(await wrapper.getAttribute("data-dashboard-key"), `${endYear}::${longProjectName}`);
        assert(await wrapper.locator("iframe.mobile").count(), "The portrait iframe remains selected by the original name.");
        assert.deepEqual(errors, []);
        console.log("The padded project bubble follows the pointer between rows, then expands and reveals the hidden preview.");
    } finally {
        await page.close();
    }
}

async function verifyVisibleVisitTime(browser, origin) {
    const page = await browser.newPage(phone);
    try {
        await page.route(/^https?:\/\//, (route) =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await page.addInitScript(() => {
            window.visitTestClock = { now: 0, visibility: "visible" };
            Object.defineProperty(performance, "now", { value: () => window.visitTestClock.now });
            Object.defineProperty(document, "visibilityState", { get: () => window.visitTestClock.visibility });
        });
        const saved = page.waitForResponse((response) =>
            response.url() === origin + "/ws/analytics/events" && response.request().postDataJSON()?.type === "visit");
        await page.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
        assert.equal((await saved).status(), 204);
        const visit = visitorVisits.at(-1);
        assert.equal(visit.device, "mobile");
        assert.match(visit.visitId, /^[0-9a-f-]{36}$/);

        async function report(seconds, update) {
            const observed = page.waitForResponse((response) => {
                if (response.url() !== origin + "/ws/analytics/events") return false;
                const event = response.request().postDataJSON();
                return event?.type === "duration" && event.visitId === visit.visitId && event.visibleSeconds === seconds;
            });
            await page.evaluate(update);
            assert.equal((await observed).status(), 204);
        }

        await report(10, () => {
            window.visitTestClock.now = 10000;
            window.visitTestClock.visibility = "hidden";
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await report(14, () => {
            window.visitTestClock.now = 30000;
            window.visitTestClock.visibility = "visible";
            document.dispatchEvent(new Event("visibilitychange"));
            window.visitTestClock.now = 34000;
            window.dispatchEvent(new Event("pagehide"));
        });
        assert.deepEqual(visitorDurations.filter(({ visitId }) => visitId === visit.visitId)
            .map(({ visibleSeconds }) => visibleSeconds), [10, 14]);
        console.log("Visitor telemetry detects a phone and excludes time spent in a hidden tab.");
    } finally {
        await page.close();
    }
}

async function swipeTimeline(page, belt) {
    const box = await belt.boundingBox();
    assert(box, "The mobile belt must be visible to touch.");
    assert(box.width > box.height * 1.5, "The mobile belt must be laid out horizontally.");
    const y = Math.round(box.y + box.height * 0.5);
    const start = box.x + box.width * 0.78;
    const distance = box.width * 0.58;
    const cdp = await page.context().newCDPSession(page);
    try {
        for (let step = 0; step <= 6; step++) {
            await cdp.send("Input.dispatchTouchEvent", {
                type: step ? "touchMove" : "touchStart",
                touchPoints: [{ x: Math.round(start - distance * step / 6), y }],
            });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
        await cdp.detach();
    }
}

function mobileSampleProject(page, year) {
    return page.locator(".mobile-project-list")
        .getByRole("button", { name: `Open project: Sample project ${year}`, exact: true });
}

async function waitForMobileYear(page, year) {
    await page.locator(".mobile-project-heading").filter({ hasText: new RegExp(`^${year} Projects$`) }).waitFor();
    await mobileSampleProject(page, year).waitFor();
}

async function verifyMobileGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", phone);
    try {
        await page.locator("html.mobile-gallery.no-webgpu").waitFor({ state: "attached" });
        const belt = page.locator("div.timelineBelt");
        const fallback = belt.locator(".mobile-year-fallback");
        const modal = page.locator("dialog.mobile-project-dialog");
        const allYears = page.getByRole("button", { name: "All years", exact: true });
        await fallback.waitFor();
        assert.equal(await belt.locator("canvas.timelineBelt").isVisible(), false);
        assert.equal(await modal.isVisible(), false);
        await waitForMobileYear(page, endYear);
        const thumbnail = page.locator(".mobile-project-list")
            .getByRole("button", { name: "Open project: WebGPU 3D GIS Dashboard", exact: true }).locator("img");
        await thumbnail.waitFor();
        await thumbnail.evaluate((image) => image.decode());
        for (let year = Math.max(startYear, endYear - 2); year <= endYear; year++) {
            assert(await fallback.getByRole("button", { name: `Show projects from ${year}`, exact: true }).isVisible());
        }
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

        let previewYear = endYear;
        if (startYear !== endYear) {
            await swipeTimeline(page, belt);
            await waitForMobileYear(page, startYear);
            await fallback.getByRole("button", { name: `Show projects from ${endYear}`, exact: true }).tap();
            await waitForMobileYear(page, endYear);
            previewYear = endYear - 1;
            await fallback.getByRole("button", { name: `Show projects from ${previewYear}`, exact: true }).tap();
            await waitForMobileYear(page, previewYear);
        }

        await allYears.tap();
        assert.equal(await allYears.getAttribute("aria-pressed"), "true");
        await page.getByRole("heading", { name: "All projects", exact: true }).waitFor();
        const yearGroups = await page.locator(".mobile-project-group").evaluateAll((groups) => groups.map((group) => ({
            year: Number(group.querySelector("h3").textContent),
            projectYears: [...group.querySelectorAll(".mobile-project-list > li")].map((project) => Number(project.dataset.year)),
        })));
        const fixtureYears = Array.from(new Set(projects.map((project) => project.year))).sort((a, b) => b - a);
        assert.deepEqual(yearGroups.map(({ year }) => year), fixtureYears);
        for (const { year, projectYears } of yearGroups) {
            assert.deepEqual(projectYears, projects.filter((project) => project.year === year).map((project) => project.year));
        }

        await mobileSampleProject(page, startYear).tap();
        await modal.waitFor();
        await page.frameLocator(".mobile-preview-frame").getByRole("heading", { name: "Sample project preview" }).waitFor();
        const geometry = await modal.evaluate((element) => {
            const { top, left, width, height, right } = element.getBoundingClientRect();
            const close = element.querySelector(".mobile-preview-close").getBoundingClientRect();
            return {
                modal: element.matches(":modal"),
                viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
                top, left, width, height, right, closeTop: close.top, closeRight: close.right,
            };
        });
        assert(geometry.modal, "The preview must open inside the page as a native modal.");
        assert(geometry.width >= geometry.viewportWidth * 0.88);
        assert(geometry.height >= geometry.viewportHeight * 0.84);
        assert(Math.abs(geometry.top + geometry.height / 2 - geometry.viewportHeight / 2) < 24);
        assert(Math.abs(geometry.left + geometry.width / 2 - geometry.viewportWidth / 2) < 4);
        assert(geometry.closeTop - geometry.top < 54 && geometry.right - geometry.closeRight < 24);
        await modal.locator(".mobile-preview-close").tap();
        await modal.waitFor({ state: "hidden" });
        assert.equal(await allYears.getAttribute("aria-pressed"), "true");
        await allYears.tap();
        assert.equal(await allYears.getAttribute("aria-pressed"), "false");
        await waitForMobileYear(page, previewYear);
        await mobileSampleProject(page, previewYear).tap();
        await modal.waitFor();
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
        await waitForMobileYear(page, previewYear);
        assert.deepEqual(errors, []);
        console.log("The mobile gallery filters by year, lists year groups newest first, and opens a centered in-page preview.");
    } finally {
        await page.close();
    }
}

async function verifyMobileGpuTimeline(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?modern", phone);
    try {
        await waitForMobileYear(page, endYear);
        const belt = page.locator("div.timelineBelt.is-mobile-model-ready");
        await belt.waitFor({ timeout: 15000 });
        const allYears = page.getByRole("button", { name: "All years", exact: true });
        const buttonBounds = await allYears.boundingBox();
        const titleBounds = await page.locator(".mainFrame > .title > p.title").boundingBox();
        assert(buttonBounds && titleBounds && buttonBounds.x >= titleBounds.x + titleBounds.width);
        assert(Math.abs(buttonBounds.y + buttonBounds.height / 2 - titleBounds.y - titleBounds.height / 2) < 4);
        assert(await belt.locator("canvas.timelineBelt").isVisible());
        assert.equal(await belt.locator(".mobile-year-fallback").isVisible(), false);
        const labels = belt.locator(".timeList.is-ready > li[data-year]");
        await labels.first().waitFor({ state: "attached" });
        assert.equal(await labels.count(), 9, "Mobile WebGPU must reuse the nine physical board positions.");
        const recent = [endYear - 2, endYear - 1, endYear].filter((year) => year >= startYear);
        const boards = await labels.evaluateAll((items, years) => items
            .filter((item) => years.includes(Number(item.dataset.year)) && Number(item.style.opacity) > 0.5)
            .map((item) => {
                const rect = item.getBoundingClientRect();
                const lines = [...item.querySelectorAll(".mobile-year-digits > span")].map((line) => {
                    const bounds = line.getBoundingClientRect();
                    return { text: line.textContent, x: bounds.x + bounds.width / 2, y: bounds.y };
                });
                return {
                    year: Number(item.dataset.year), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
                    width: rect.width, height: rect.height, lines,
                };
            }).sort((a, b) => a.x - b.x), recent);
        assert.deepEqual(boards.map(({ year }) => year), recent, "The front-facing boards run left to right by year.");
        for (const { year, width, height, lines } of boards) {
            assert(height > width, "The faces remain upright when the belt runs horizontally.");
            const digits = String(year).padStart(4, "0");
            assert.deepEqual(lines.map(({ text }) => text), [digits.slice(0, 2), digits.slice(2)]);
            assert(lines[0].y < lines[1].y, "The two upright digit lines must stack vertically.");
            assert(Math.abs(lines[0].x - lines[1].x) < 4, "The digit lines must stay aligned on the board.");
        }
        if (boards.length > 1) {
            const across = boards.at(-1).x - boards[0].x;
            const verticalSpread = Math.max(...boards.map(({ y }) => y)) - Math.min(...boards.map(({ y }) => y));
            assert(across > verticalSpread * 2, "The front-facing plates must form a horizontal row.");
            const previousTransforms = await labels.evaluateAll((items) => items.map((item) => item.style.transform));
            await allYears.tap();
            assert.equal(await belt.locator('.timeList.is-ready > li[aria-pressed="true"]').count(), 0);
            await swipeTimeline(page, belt);
            await page.waitForFunction((before) => [...document.querySelectorAll(".timeList.is-ready > li")]
                .some((item, index) => item.style.transform !== before[index]), previousTransforms);
            await waitForMobileYear(page, startYear);
            assert.equal(await allYears.getAttribute("aria-pressed"), "false");
        }
        assert.deepEqual(errors, []);
        console.log("Mobile WebGPU renders front-facing horizontal boards with upright stacked digits and touch scrolling.");
    } finally {
        await page.close();
    }
}

async function verifyArchitectureLens(page) {
    const node = page.locator(".architecture-bg-body > svg .node").first();
    const lens = page.locator(".architecture-lens");
    await node.hover();
    const box = await node.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(point.x, point.y);
    await lens.waitFor();

    const sample = await lens.evaluate((host, { x, y }) => {
        const source = host.parentElement.querySelector(".architecture-bg-body > svg");
        const copy = host.shadowRoot.querySelector("svg");
        const originalMatrix = source.getScreenCTM();
        const sampleMatrix = copy.getScreenCTM();
        const originalPoint = new DOMPoint(x, y).matrixTransform(originalMatrix.inverse());
        const magnifiedPoint = originalPoint.matrixTransform(sampleMatrix);
        return {
            error: Math.hypot(magnifiedPoint.x - x, magnifiedPoint.y - y),
            zoom: sampleMatrix.a / originalMatrix.a,
        };
    }, point);
    assert(sample.error < 2, `The magnified point drifted ${sample.error}px from the cursor`);
    assert(Math.abs(sample.zoom - 2.25) < 0.03);

    const delayedFrame = await page.evaluateHandle(() => {
        const requestFrame = window.requestAnimationFrame;
        const waiting = [];
        window.requestAnimationFrame = (callback) => -waiting.push(callback);
        return () => {
            window.requestAnimationFrame = requestFrame;
            for (const callback of waiting) window.requestAnimationFrame(callback);
        };
    });
    try {
        await page.mouse.click(point.x, point.y);
        const selected = await lens.evaluate((host) => {
            const original = host.parentElement.querySelector(".architecture-bg-body > svg .node");
            const copy = host.shadowRoot.getElementById(original.id);
            const selectedClass = "is-architecture-node-selected";
            return { original: original.classList.contains(selectedClass), lens: copy?.classList.contains(selectedClass) };
        });
        assert.deepEqual(selected, { original: true, lens: true }, "Selection must reach the lens before the next animation frame.");
    } finally {
        await delayedFrame.evaluate((resume) => resume());
    }
    await page.mouse.move(0, 0);
    await lens.waitFor({ state: "hidden" });
    console.log("The architecture lens magnifies the cursor point and keeps source nodes clickable.");
}

async function verifySharedProject(browser, origin, { mobile = false } = {}) {
    const sharedYear = mobile ? startYear : endYear;
    const sharedName = `Sample project ${sharedYear}`;
    const params = new URLSearchParams({ noGraphics: "1", project: sharedName });
    if (!mobile) params.set("year", String(sharedYear));
    const { page, errors } = await openPage(browser, origin, `/?${params}`, mobile ? phone : undefined);
    try {
        const frame = mobile ? "dialog.mobile-project-dialog[open] iframe" : ".iframe-wrapper.is-dashboard-pinned iframe";
        await page.locator(frame).waitFor({ state: "attached" });
        assert.equal(new URL(page.url()).origin, origin);
        assert.equal(new URL(page.url()).searchParams.get("project"), sharedName);
        const preview = page.frameLocator(frame);
        await preview.getByRole("heading", { name: "Sample project preview" }).waitFor({ state: "attached" });
        if (mobile) {
            const dialog = page.getByRole("dialog", { name: sharedName });
            await dialog.getByRole("button", { name: "Close project preview" }).tap();
            await dialog.waitFor({ state: "hidden" });
            await waitForMobileYear(page, sharedYear);
        } else {
            await verifyArchitectureLens(page);
        }
        assert.deepEqual(errors, []);
        console.log(mobile
            ? "Project-only mobile share link restores its preview."
            : "Full share link restores its preview without WebGPU.");
    } finally {
        await page.close();
    }
}

async function verifyAnalyticsAdmin(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/analytics.html");
    try {
        const statsURL = `${origin}/ws/analytics/admin/stats`;
        const password = page.getByLabel("Password");
        await password.waitFor();
        assert.equal((await page.request.get(statsURL)).status(), 401);

        await password.fill(testPassword);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.getByText(projects[0].name, { exact: true }).waitFor();
        await page.locator("#chart-plot svg").waitFor();
        assert.equal(await page.locator("#visit-count").textContent(), "12");
        assert.equal(await page.locator("#project-count").textContent(), "4");
        assert.equal(analyticsPeriods.at(-1), "day");

        for (const [label, period] of [["Hourly", "hour"], ["Weekly", "week"], ["Monthly", "month"]]) {
            const switched = page.waitForResponse((response) => response.url() === `${statsURL}?period=${period}`);
            await page.getByText(label, { exact: true }).click();
            assert.equal((await switched).status(), 200);
            assert.equal(analyticsPeriods.at(-1), period);
        }

        const row = page.getByRole("row").filter({ hasText: visitorIp });
        await row.waitFor();
        await row.getByText(/Mobile/).waitFor();
        await row.getByText("~1m 10s", { exact: true }).waitFor();
        const basemap = await page.request.get(origin + "/resources/visitor-world.svg");
        assert.equal(basemap.status(), 200);
        assert.match(basemap.headers()["content-type"], /image\/svg\+xml/);
        const pin = page.getByRole("button", { name: /Seattle, United States · 6 visits/ });
        await pin.press("Enter");
        await page.locator("#geo-selection").getByText(/6 visits · 1 IP/).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        assert(await page.locator("#visitor-map").isVisible());
        await page.setViewportSize({ width: 1440, height: 900 });
        const search = page.getByRole("searchbox", { name: "Search visitors" });
        const visitorPath = "/ws/analytics/admin/visitors";
        const isVisitorSearch = (url, term) => url.pathname === visitorPath && url.searchParams.get("search") === term;
        const searches = [];
        const recordSearch = (request) => {
            const url = new URL(request.url());
            if (url.pathname === visitorPath) searches.push(url.searchParams.get("search"));
        };
        page.on("request", recordSearch);
        let releaseFirstSearch;
        const firstSearchHeld = new Promise((resolve) => { releaseFirstSearch = resolve; });
        await page.route((url) => isVisitorSearch(url, "Seattle"), async (route) => {
            await firstSearchHeld;
            await route.continue();
        }, { times: 1 });
        const firstSearch = page.waitForRequest((request) => isVisitorSearch(new URL(request.url()), "Seattle"));
        await search.fill("Seattle");
        await firstSearch;
        const noMatch = page.waitForResponse((response) => isVisitorSearch(new URL(response.url()), "Singapore"));
        try {
            await search.fill("Sing");
            await search.fill("Singapore");
        } finally {
            releaseFirstSearch();
        }
        assert.equal((await noMatch).status(), 200);
        await row.waitFor({ state: "hidden" });
        assert.deepEqual(searches, ["Seattle", "Singapore"]);
        page.off("request", recordSearch);
        const ipMatch = page.waitForResponse((response) => isVisitorSearch(new URL(response.url()), visitorIp));
        await search.fill(visitorIp);
        assert.equal((await ipMatch).status(), 200);
        await row.waitFor();

        const blocked = page.waitForResponse((response) => new URL(response.url()).pathname === visitorPath + "/block");
        await row.getByRole("button", { name: "Block " + visitorIp }).press("Enter");
        assert.equal((await blocked).status(), 204);
        await row.getByText("Blocked", { exact: true }).waitFor();
        const access = page.getByLabel("Access", { exact: true });
        await access.selectOption("allowed");
        await row.waitFor({ state: "hidden" });
        await access.selectOption("blocked");
        await row.getByRole("button", { name: "Unblock " + visitorIp }).press("Enter");
        await row.waitFor({ state: "hidden" });
        await access.selectOption("all");
        await row.waitFor();

        await page.getByLabel("Delete visits older than").selectOption("3m");
        await page.getByRole("button", { name: "Review deletion" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(/older than 3 months/).waitFor();
        await dialog.getByRole("button", { name: "Cancel" }).click();
        assert.deepEqual(historyDeletions, []);
        await page.getByRole("button", { name: "Review deletion" }).click();
        await dialog.getByRole("button", { name: "Delete history" }).click();
        await page.locator("#visitor-status").getByText("2 visits deleted.").waitFor();
        await row.getByRole("button", { name: "Delete history for " + visitorIp }).click();
        await dialog.getByRole("button", { name: "Delete history" }).click();
        await row.waitFor({ state: "hidden" });
        assert.deepEqual(historyDeletions, [{ olderThan: "3m" }, { ip: visitorIp }]);

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByText(projects[0].name, { exact: true }).waitFor();
        await page.getByRole("button", { name: "Sign out" }).click();
        await password.waitFor();
        assert.equal((await page.request.get(statsURL)).status(), 401);
        assert.deepEqual(errors, []);
        console.log("Analytics admin shows charts and the visitor map, filters IPs, blocks and unblocks, deletes confirmed history, and signs out.");
    } finally {
        await page.close();
    }
}

try {
    await build({
        root,
        configLoader: "native",
        resolve: { preserveSymlinks: true },
        build: { outDir: output, emptyOutDir: true },
        logLevel: "error",
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const launchArgs = [
        "--disable-crashpad-for-testing",
        // Windows can assign the fixture a port that Chromium reserves for another protocol.
        `--explicitly-allowed-ports=${server.address().port}`,
    ];
    const scenarios = [
        [verifyGpuGallery, ["--enable-unsafe-webgpu", "--use-angle=swiftshader"]],
        [verifyMobileGpuTimeline, ["--enable-unsafe-webgpu", "--use-angle=swiftshader"]],
        [verifyMobileGallery],
        [verifyFallbackGallery],
        [verifyProjectBubbleFlight],
        [verifyVisibleVisitTime],
        [verifySharedProject],
        [(browser, site) => verifySharedProject(browser, site, { mobile: true })],
        [verifyAnalyticsAdmin],
    ];
    // Give each scenario its own Chromium process, including a clean GPU and scheduler state.
    for (const [verify, extraArgs = []] of scenarios) {
        const browser = await chromium.launch({ args: [...launchArgs, ...extraArgs] });
        try {
            await verify(browser, origin);
        } finally {
            await browser.close();
        }
    }
} finally {
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => wss.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    if (path.resolve(output).startsWith(buildPrefix)) {
        await rm(output, { recursive: true, force: true });
    }
}
