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
const desktopPreviewScale = 0.9;
const mobilePreviewScale = 0.8;
const { startYear, endYear } = TIMELINE_CONFIG;
const initialMobileYear = endYear;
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
const documentName = "Late-added document";
const documentPreviewPath = "/fixture-preview.PDF?view=1";
const bubblePreviewPath = "/fixture-preview?project=bubble";
for (const name of ["WebGPU 3D GIS Dashboard", "Par Seeker", longProjectName]) {
    projects.push({
        ...projects.at(-1),
        name,
        URLs: [name === longProjectName ? bubblePreviewPath : "/fixture-preview"],
        dashboardKey: `${endYear}::${name}`,
        subtitleTags: name === "Par Seeker" ? ["FastAPI", "MongoDB", "Stripe Connect"] :
            name === longProjectName ? ["Long title", "Project preview"] : undefined,
    });
}
projects.push({ ...projects[0], name: documentName, URLs: [documentPreviewPath],
    dashboardKey: `${startYear}::${documentName}` });
const phoneProject = "Insurance Agent Content Publishing App";
projects.push({ ...projects[0], name: `${phoneProject} (mobile)`,
    dashboardKey: `${startYear}::${phoneProject} (mobile)` });

const app = express();
const analyticsEvents = [];
const analyticsPeriods = [];
const analyticsZones = [];
const visitorVisits = [];
const visitorDurations = [];
const visitorPageDurations = [];
const visitorHistoryRequests = [];
const testPassword = randomUUID();
const excludedOwnerIps = new Set();
const visitorIp = "8.8.4.4";
const crawlerRules = new Map([
    ["66.249.70.64/27", { kind: "known-crawler", excluded: true }],
    ["135.232.20.17", { kind: "suspected-automation", excluded: true }],
]);
const visitor = {
    ip: visitorIp, visits: 6, lastSeenAt: "2026-05-31T13:00:00Z", blocked: false,
    location: { city: "Seattle", country: "United States", latitude: 47.61, longitude: -122.33 },
    devices: ["mobile", "desktop"], activeSeconds: 70, lastVisitSeconds: 25, timedVisits: 5,
    lastArrival: { sourceDomain: "news.example", entryProject: "WebGPU 3D GIS Dashboard" },
};
const nearbyIps = ["8.8.4.10", "8.8.4.5"];
function filteredVisitors({ range, status, search, sort, direction }) {
    const candidates = range === "7d" ? [visitor,
        ...nearbyIps.map((ip, index) => ({ ...visitor, ip, visits: 5 - index,
            devices: index ? ["tablet"] : ["desktop"], activeSeconds: index ? null : 42,
            lastSeenAt: `2026-05-31T12:${50 - index * 10}:00Z` }))] : [visitor];
    const rows = candidates.filter((row) =>
        (status === "all" || (status === "blocked") === row.blocked) &&
        (row.visits || row.blocked) &&
        (!search || search.toLowerCase() === "seattle" || search === row.ip));
    const sign = direction === "asc" ? 1 : -1;
    if (sort === "ip") rows.sort((a, b) => sign * a.ip.localeCompare(b.ip, "en", { numeric: true }));
    if (sort === "lastSeen") rows.sort((a, b) => sign * a.lastSeenAt.localeCompare(b.lastSeenAt));
    return rows;
}
const historyDeletions = [];
const visitHistory = [
    { seenAt: "2026-05-31T12:23:00Z", device: "desktop", visibleSeconds: 15,
        arrival: { sourceDomain: null, entryProject: "Earlier entry" } },
    { seenAt: "2026-05-31T12:24:00Z", device: "desktop", visibleSeconds: 10,
        arrival: { sourceDomain: null, entryProject: null } },
    { seenAt: "2026-05-31T12:45:00Z", device: "mobile", visibleSeconds: null },
    { seenAt: "2026-05-31T13:00:00Z", device: "mobile", visibleSeconds: 9,
        arrival: { sourceDomain: null, entryProject: "Concurrent visit" } },
    { seenAt: "2026-05-31T13:00:00Z", device: "mobile", visibleSeconds: 25,
        arrival: { sourceDomain: "news.example", entryProject: null },
        pageSegments: [
            { segment: 0, startedSeconds: 0, visibleSeconds: 8, year: endYear },
            { segment: 1, startedSeconds: 8, visibleSeconds: 17, name: "WebGPU 3D GIS Dashboard", year: endYear },
        ] },
];
const contacts = [];
app.use("/ws/analytics", createAnalyticsRouter({
    password: testPassword,
    clientIp: () => "1.1.1.1",
    contacts: {
        async submit(ip, contact) {
            const id = String(contacts.length + 1).padStart(24, "0");
            contacts.unshift({ id, ip, contact, submittedAt: new Date().toISOString() });
        },
        async list(page) {
            const start = (page - 1) * 20;
            return { contacts: contacts.slice(start, start + 20), page, pageSize: 20, total: contacts.length };
        },
        async delete(id) {
            const index = contacts.findIndex(item => item.id === id);
            if (index < 0) return false;
            contacts.splice(index, 1);
            return true;
        },
    },
    ownerIps: {
        async list() { return [...excludedOwnerIps]; },
        async setExcluded(ip, excluded) { if (excluded) excludedOwnerIps.add(ip); else excludedOwnerIps.delete(ip); },
    },
    crawlerExclusions: {
        async get() {
            const entries = [...crawlerRules].map(([target, rule]) => ({ target, ...rule }));
            return { entries, excludedIps: entries.filter(({ excluded }) => excluded).map(({ target }) => target),
                classify: (ip) => crawlerRules.get(ip)?.kind ?? null };
        },
        async setExcluded(target, excluded) {
            crawlerRules.set(target, { kind: crawlerRules.get(target)?.kind ?? "manual", excluded });
            return target;
        },
    },
    visitors: {
        async recordVisit(ip, details) {
            visitorVisits.push({ ip, ...details });
            return new Date(details.seenAt);
        },
        async recordDuration(ip, visitId, visibleSeconds) { visitorDurations.push({ ip, visitId, visibleSeconds }); },
        async recordPageDuration(ip, event) { visitorPageDurations.push({ ip, ...event }); },
        async historyOverview() {
            return { intervalMinutes: 15, buckets: [
                { start: "2026-05-31T12:15:00.000Z", count: 2 },
                { start: "2026-05-31T12:45:00.000Z", count: 1 },
                { start: "2026-05-31T13:00:00.000Z", count: 2 },
            ], entries: [
                { entryKnown: true, entryProject: null, visits: 2, timedVisits: 2, activeSeconds: 35 },
                { entryKnown: true, entryProject: "Earlier entry", visits: 1, timedVisits: 1, activeSeconds: 15 },
                { entryKnown: true, entryProject: "Concurrent visit", visits: 1, timedVisits: 1, activeSeconds: 9 },
                { entryKnown: false, entryProject: null, visits: 1, timedVisits: 0, activeSeconds: null },
            ] };
        },
        async history(filters) {
            visitorHistoryRequests.push(filters);
            let visits = visitHistory;
            if (filters.bucketStart) {
                const start = filters.bucketStart.getTime();
                const end = start + filters.intervalMinutes * 60_000;
                visits = visits.filter(({ seenAt }) => Date.parse(seenAt) >= start && Date.parse(seenAt) < end);
            }
            return { visits, total: visits.length, pageSize: 100,
                maxVisibleSeconds: Math.max(0, ...visits.map(({ visibleSeconds }) => visibleSeconds ?? 0)) };
        },
        async list(filters, _currentIp, excluded = []) {
            const rows = filteredVisitors(filters).filter(({ ip }) => !excluded.includes(ip));
            const pageSize = filters.range === "7d" ? 2 : 15;
            const start = (filters.page - 1) * pageSize;
            const devices = new Map();
            for (const row of rows) {
                for (const device of row.devices) devices.set(device, (devices.get(device) ?? 0) + 1);
            }
            return {
                rows: rows.slice(start, start + pageSize), total: rows.length, pageSize, geoConfigured: true,
                charts: {
                    visits: rows.filter(({ visits }) => visits > 0).sort((first, second) => second.visits - first.visits)
                        .map(({ ip, visits }) => ({ ip, visits })),
                    devices: [...devices].map(([device, ips]) => ({ device, ips })),
                    activeTime: rows.filter(({ activeSeconds }) => activeSeconds !== null)
                        .sort((first, second) => second.activeSeconds - first.activeSeconds)
                        .map(({ ip, activeSeconds }) => ({ ip, activeSeconds })),
                },
                places: visitor.visits && rows.length ? [{ ...visitor.location,
                    visits: rows.reduce((sum, row) => sum + row.visits, 0), addresses: rows.length }] : [],
            };
        },
        async mapIps(filters, _currentIp, excluded = []) {
            const rows = filteredVisitors(filters).filter(({ ip }) => !excluded.includes(ip))
                .map(({ ip }, index) => ({ ip, tablePage: Math.floor(index / 2) + 1 }));
            const total = filters.latitude === visitor.location.latitude && filters.longitude === visitor.location.longitude
                ? rows.length : 0;
            return { rows: total ? rows : [], total, pageSize: 30 };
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
        async resolveEntryProject({ project, year }) {
            return projects.find(({ name, year: projectYear }) => name === project && (year === null || year === projectYear))?.name ?? null;
        },
        async record(event) {
            analyticsEvents.push(event);
            return true;
        },
        async allTimeStats(excludedIps = []) {
            return {
                start: "2026-12-04T13:00:00Z", visits: excludedIps.includes(visitorIp) ? 1_232 : 1_234, projectViews: 456,
                projects: [{ name: projects[0].name, year: startYear, views: 456 }],
            };
        },
        async chartStats(period, _zone, _excludedIps, { start, end }) {
            const unit = start ? { hour: "minute", day: "hour", week: "day", month: "day" }[period] : period;
            const cutoff = "2026-12-04T13:00:00Z";
            const partialStart = period === "month" && Boolean(start) &&
                Date.parse(start) < Date.parse(cutoff) && Date.parse(end) > Date.parse(cutoff);
            const first = !start || partialStart ? cutoff : start;
            const step = { minute: 300_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000 }[unit];
            const series = [0, 1, 2].map((index) => ({
                bucket: new Date(Date.parse(first) + step * index).toISOString(), visits: index + 1, projectViews: index,
            })).filter(({ bucket }) => Date.parse(bucket) < Date.parse(end));
            return { start: first, end, unit, series, partialStart };
        },
        async stats(period, timeZone, excludedIps = [], { summaryOffset } = {}) {
            analyticsPeriods.push(period);
            analyticsZones.push(timeZone);
            const removed = excludedIps.includes(visitorIp) ? 2 : 0;
            const [visits, projectViews] = { hour: [3, 1], day: [7, 3], week: [8, 3], month: [9, 2] }[period];
            const previousViews = 4 - projectViews - Number(excludedIps.includes(visitorIp));
            const tokyo = timeZone === "Asia/Tokyo";
            const starts = {
                day: tokyo ? ["2027-01-05", "2027-01-06", "2027-01-07"] : ["2027-01-04", "2027-01-05", "2027-01-06"],
                week: ["2026-12-21", "2026-12-28", "2027-01-04"],
                month: ["2026-11-01", "2026-12-01", "2027-01-01"],
            };
            const offset = tokyo ? "T00:00:00+09:00" : "T00:00:00-05:00";
            const buckets = period === "hour"
                ? ["2027-01-07T01:00:00Z", "2027-01-07T02:00:00Z", "2027-01-07T03:00:00Z"]
                : starts[period].map((start) => start + offset);
            const nextBucket = {
                hour: "2027-01-07T04:00:00Z",
                day: (tokyo ? "2027-01-08" : "2027-01-07") + offset,
                week: "2027-01-11" + offset,
                month: "2027-02-01" + offset,
            }[period];
            const ranking = [
                [{ name: projects[0].name, year: startYear, views: projectViews, sources: [
                    { source: "hrjlhy.com", views: 1 }, { source: "resume", views: projectViews - 1 },
                ].filter(({ views }) => views > 0) }],
                previousViews ? [{ name: projects[1].name, year: projects[1].year, views: previousViews }] : [],
                [],
            ];
            return {
                asOf: "2027-01-07T03:27:00Z",
                nextBucket,
                totalVisits: 12 - removed,
                totalProjectViews: previousViews + projectViews,
                series: [
                    { bucket: buckets[0], visits: 1, projectViews: 0 },
                    { bucket: buckets[1], visits: 11 - visits - removed, projectViews: previousViews },
                    { bucket: buckets[2], visits, projectViews },
                ],
                projects: ranking[summaryOffset] ?? ranking[0],
            };
        },
    },
}));
app.get(["/fixture-preview", "/fixture-preview.PDF"], (_request, response) => response.send(
    '<h1>Sample project preview</h1><button type="button" onclick="this.textContent=\'Preview tapped\'">Preview action</button>'
));
app.get("/ws/project-list", (_request, response) => response.json(
    projects.map(({ name, year, URLs, subtitleTags }) => ({ name, year, URLs, subtitleTags }))
));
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
        colorScheme: "light",
        ...options,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:\/\//, (request) =>
        new URL(request.request().url()).origin === origin ? request.continue() : request.abort()
    );
    await page.route("https://www.hrjlhy.com/index_old.html", (route) =>
        route.fulfill({ contentType: "text/html", body: "<button>Portfolio</button>" }));
    await page.goto(origin + route, { waitUntil: "domcontentloaded" });
    return { page, errors };
}

async function dismissInitialPortfolio(page) {
    // The preview may already have finished loading on a fast connection.
    await page.keyboard.press("Escape");
    await page.locator(".portfolio-card:not(.active):not(.is-turning)").waitFor();
}

// The thumbnail appears over the label as soon as the pointer enters a row.
// Target the number so the preview cannot intercept the same hover action.
const projectNumber = { position: { x: 18, y: 10 } };

async function verifyInitialProjectList(browser, origin) {
    const page = await browser.newPage({
        viewport: { width: 1700, height: 820 }, colorScheme: "dark", reducedMotion: "no-preference",
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const details = Promise.withResolvers();
    const lateList = Promise.withResolvers();
    try {
        await page.route("https://www.hrjlhy.com/index_old.html", route =>
            route.fulfill({ contentType: "text/html", body: "Portfolio" }));
        await page.routeWebSocket(url => url.pathname === "/ws", socket => {
            const server = socket.connectToServer();
            server.onMessage(async message => {
                await details.promise;
                const response = JSON.parse(message);
                response.data.find(item => item.name === "Par Seeker").dashboard = { description: "Full details" };
                socket.send(JSON.stringify(response));
            });
        });
        await page.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
        const row = page.getByRole("button", { name: "Open project: Par Seeker", exact: true });
        const original = await row.elementHandle();
        assert.equal(await row.getAttribute("data-index"), "1");
        await row.click(projectNumber);
        const card = await page.locator(".flip-card.is-preparing").elementHandle();
        details.resolve();
        await page.waitForFunction(() =>
            document.querySelector(".dashboards .description span").textContent === "Full details");
        assert(await original.evaluate(el => el.isConnected && el.matches(".checked")),
            "The full response must preserve the selected row.");
        await page.locator(".flip-card.is-turning").waitFor();
        assert(await original.evaluate(el => el.matches(":hover")), "Keep the pointer on the highlighted row.");
        assert.deepEqual(await card.evaluate(el => [
            getComputedStyle(el).boxShadow, getComputedStyle(el).backgroundImage,
            getComputedStyle(el, "::after").display, getComputedStyle(el.querySelector(".card-back")).boxShadow !== "none",
        ]), ["none", "none", "none", true], "Only the rotating face should paint the card edge.");
        await page.locator(".flip-card.active:not(.is-turning) iframe.show").waitFor();
        assert(await card.evaluate(el => el.isConnected && el.dataset.dashboardKey.endsWith("::Par Seeker")));

        // Reverse the race on refresh. A late list must never roll back live data.
        await page.route(origin + "/ws/project-list", async route => {
            await lateList.promise;
            await route.fulfill({ json: [{ name: "Stale", year: endYear, URLs: ["/fixture-preview"] }] });
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        await row.waitFor();
        const live = await row.elementHandle();
        const received = page.waitForResponse(origin + "/ws/project-list");
        lateList.resolve();
        await (await received).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert(await live.evaluate(el => el.isConnected));
        assert.deepEqual(errors, []);
    } finally {
        details.resolve();
        lateList.resolve();
        await page.close();
    }
    console.log("The first project list opens a card before details arrive, without a second hover rim or stale refresh.");
}

async function verifyProjectListScroll(browser, origin) {
    const fixtureCount = projects.length;
    for (let index = 0; index < 12; index += 1) {
        projects.push({ name: `Overflow project ${index}`, year: startYear, URLs: ["/fixture-preview"] });
    }
    const { page, errors } = await openPage(browser, origin, "/?modern");
    try {
        await dismissInitialPortfolio(page);
        await page.locator(".timeList.is-ready > li[data-year]").first().waitFor({ state: "attached" });
        await page.waitForFunction((count) => document.querySelectorAll(".hotzone-list > li").length === count, projects.length);
        const list = page.locator(".hotzone-list");
        const host = page.locator(".projectList");
        const bubble = page.locator(".project-thumbnail-popover.is-visible");
        assert(await list.evaluate((element) => element.scrollWidth - element.clientWidth > 320));

        await list.locator("li").first().hover(projectNumber);
        const preview = await bubble.boundingBox();
        const bounds = await list.boundingBox();
        const point = { x: preview.x + preview.width / 2, y: preview.y + preview.height / 2 };
        await page.mouse.move(point.x, point.y);
        assert(await page.evaluate(({ x, y }) =>
            Boolean(document.elementFromPoint(x, y)?.closest(".project-thumbnail-popover")), point));
        await page.mouse.wheel(0, 140);
        await page.waitForFunction(() => document.querySelector(".hotzone-list").scrollLeft >= 140);

        const right = bounds.x + bounds.width - 8;
        const left = bounds.x + 8;
        const middleY = bounds.y + bounds.height / 2;
        const getScroll = () => list.evaluate((element) => element.scrollLeft);
        const initialMask = await host.evaluate((element) => getComputedStyle(element).maskImage);
        const beforeRight = await getScroll();
        await page.mouse.move(right, middleY);
        await page.waitForFunction(({ position, mask }) => {
            const list = document.querySelector(".hotzone-list");
            return list.scrollLeft >= position + 35 && list.parentElement.dataset.scrollEdge === "right" &&
                getComputedStyle(list.parentElement).maskImage !== mask;
        }, { position: beforeRight, mask: initialMask });

        await page.mouse.move(bounds.x + bounds.width / 2, middleY);
        const stopped = await getScroll();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await host.getAttribute("data-scroll-edge"), null);
        assert.equal(await getScroll(), stopped, "Leaving the edge must stop automatic scrolling.");

        await page.mouse.move(left, middleY);
        await page.waitForFunction(({ position, mask }) => {
            const list = document.querySelector(".hotzone-list");
            return list.scrollLeft <= position - 35 && list.parentElement.dataset.scrollEdge === "left" &&
                getComputedStyle(list.parentElement).maskImage !== mask;
        }, { position: stopped, mask: initialMask });
        await page.waitForFunction(() => {
            const list = document.querySelector(".hotzone-list");
            return list.scrollLeft === 0 && !list.parentElement.hasAttribute("data-scroll-edge");
        });
        assert.deepEqual(errors, []);
        console.log("The desktop project list scrolls over the preview bubble and at both fading edges.");
    } finally {
        projects.length = fixtureCount;
        await page.close();
    }
}

async function verifyGpuGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?modern&utm_source=resume");
    const warnings = [];
    const fixtureCount = projects.length;
    page.on("console", (message) => {
        if (message.type() === "warning") warnings.push(message.text());
    });
    try {
        await dismissInitialPortfolio(page);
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
        if (projects.filter((project) => project.year === Number(board.year)).length === 1) {
            projects.push({ name: "Another menu preview", year: Number(board.year), URLs: ["/fixture-preview"] });
        }
        await page.mouse.click(board.x, board.y);
        const expectedCount = projects.filter((project) => project.year === Number(board.year)).length;
        await page.waitForFunction(({ year, count }) => {
            const projects = document.querySelectorAll(".hotzone-list > li[data-year]");
            return projects.length === count && [...projects].every((project) => project.dataset.year === year);
        }, { year: board.year, count: expectedCount });
        await page.getByRole("button", { name: `Open project: Sample project ${board.year}`, exact: true }).waitFor();

        const firstCard = page.locator(".iframes > .iframe-wrapper").first();
        await page.locator(".iframes:not(.is-dealing) > .iframe-wrapper").first().waitFor();
        const edgePoints = await firstCard.evaluate((card) => {
            const rect = card.getBoundingClientRect();
            const { a, b, c, d } = new DOMMatrixReadOnly(getComputedStyle(card).transform);
            return [[0.56, 0.08], [0.92, 0.52]].map(([fx, fy]) => {
                const localX = fx * card.offsetWidth;
                const localY = fy * card.offsetHeight;
                const dx = localX - card.offsetWidth / 2;
                const dy = localY - card.offsetHeight / 2;
                return {
                    x: rect.left + rect.width / 2 + a * dx + c * dy,
                    y: rect.top + rect.height / 2 + b * dx + d * dy,
                    localX,
                    localY,
                };
            });
        });
        for (const point of edgePoints) {
            await page.mouse.move(point.x, point.y);
            await page.waitForFunction(({ localX, localY }) => {
                const card = document.querySelector(".iframe-wrapper");
                const x = parseFloat(card.style.getPropertyValue("--project-card-light-x"));
                const y = parseFloat(card.style.getPropertyValue("--project-card-light-y"));
                const glow = getComputedStyle(card, "::after");
                return Math.abs(x - localX) < 3 && Math.abs(y - localY) < 3 &&
                    glow.maskImage.startsWith("radial-gradient") && glow.opacity === "1";
            }, point);
        }
        await page.mouse.move(2, 2);
        await page.locator(".iframe-wrapper.has-pointer-highlight").waitFor({ state: "hidden" });

        const visitId = visitorVisits.at(-1).visitId;
        const initialVisits = visitorVisits.length;
        const initialViews = analyticsEvents.filter(({ type }) => type === "project").length;
        await firstCard.press("Enter");
        await page.waitForFunction(() => document.querySelectorAll(".iframe-wrapper iframe.show").length > 1);
        await page.waitForTimeout(1100);
        const menuDuration = page.waitForResponse((response) => {
            if (response.url() !== origin + "/ws/analytics/events") return false;
            const event = response.request().postDataJSON();
            return event?.type === "page-duration" && event.visitId === visitId &&
                event.year === Number(board.year) && event.name === undefined && event.visibleSeconds > 0;
        });
        await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
        assert.equal((await menuDuration).status(), 204);
        assert.equal(visitorVisits.length, initialVisits);
        assert.equal(analyticsEvents.filter(({ type }) => type === "project").length, initialViews);
        assert(!visitorPageDurations.some((event) => event.visitId === visitId && event.name));

        await page.locator(".tape-hitbox").click();
        const pinnedUrl = new URL(page.url());
        const pinnedName = pinnedUrl.searchParams.get("project");
        assert(projects.some(({ name, year }) => name === pinnedName && year === Number(board.year)));
        assert.deepEqual(pinnedUrl.searchParams.getAll("utm_source"), ["hrjlhy.com"]);
        const reloadedView = page.waitForResponse((response) =>
            new URL(response.url()).pathname === "/ws/analytics/events" &&
            response.request().postDataJSON()?.type === "project");
        await page.reload({ waitUntil: "domcontentloaded" });
        const reloaded = await reloadedView;
        assert.equal(reloaded.status(), 204);
        assert.deepEqual(reloaded.request().postDataJSON(), {
            type: "project", year: Number(board.year), name: pinnedName, source: "hrjlhy.com",
        });
        await page.locator(".deep-link-loader").waitFor({ state: "hidden" });

        await page.setViewportSize({ width: 1800, height: 820 });
        await page.emulateMedia({ colorScheme: "dark" });
        const shared = new URLSearchParams({ modern: "1", year: endYear, project: `Sample project ${endYear}` });
        await page.goto(`${origin}/?${shared}`, { waitUntil: "domcontentloaded" });
        const metrics = page.locator(".dashboards > .project-metrics");
        await metrics.waitFor();
        await page.locator(".deep-link-loader").waitFor({ state: "hidden" });
        const toggle = await page.getByRole("button", { name: "Dark mode", exact: true }).boundingBox();
        const metricBounds = await metrics.boundingBox();
        assert(metricBounds.y + metricBounds.height < toggle.y, "The theme control must clear the desktop metrics.");
        assert(await metrics.locator(".metric-slot").evaluateAll((slots) => slots.length === 3 && slots.every((slot) =>
            getComputedStyle(slot).backgroundImage.includes("linear-gradient(") &&
            getComputedStyle(slot, "::after").content === "none")));
        // Simulate a bubble covering the back arrow without waiting for a random landing.
        await page.locator("body > .contact-dock").evaluate(dock => { dock.style.pointerEvents = "auto"; });
        const back = page.getByRole("button", { name: "Back to all projects", exact: true });
        await back.click();
        await back.waitFor({ state: "hidden" });
        await page.locator(".portfolio-card").waitFor({ state: "attached" });
        assert.deepEqual(errors, []);
        console.log("WebGPU filtering works and the night-mode metrics clear the desktop theme control.");
    } finally {
        projects.length = fixtureCount;
        await page.close();
    }
}

async function verifyFallbackGallery(browser, origin) {
    const priorEventCount = analyticsEvents.length;
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU&utm_source=resume");
    try {
        assert.equal(await page.locator("html.no-webgpu").count(), 1);
        await dismissInitialPortfolio(page);
        await page.waitForFunction((count) =>
            document.querySelectorAll(".hotzone-list > li[data-year]").length === count,
        projects.length);
        assert.equal(await page.locator("canvas.timelineBelt").isVisible(), false);
        const renderedYears = await page.locator(".hotzone-list > li[data-year]")
            .evaluateAll((items) => items.map((item) => Number(item.dataset.year)));
        assert.deepEqual(renderedYears, projects.map((project) => project.year).toSorted((a, b) => b - a));

        const withThumbnail = page.getByRole("button", { name: "Open project: WebGPU 3D GIS Dashboard", exact: true });
        const popover = page.locator(".project-thumbnail-popover");
        const thumbnail = popover.locator(".project-thumbnail");
        assert.equal(await popover.locator("img").count(), 0);
        await withThumbnail.hover(projectNumber);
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
        await parSeeker.hover(projectNumber);
        await popover.locator('.project-thumbnail.has-image img[src$="par-seeker-mobile.webp"]').waitFor();
        assert.equal(await popover.getAttribute("data-orientation"), "portrait");
        const subtitle = popover.locator(".project-thumbnail-subtitle");
        assert.equal(await subtitle.textContent(), "FastAPI · MongoDB · Stripe Connect");
        assert(await subtitle.evaluate((element) =>
            element.getBoundingClientRect().top > element.previousElementSibling.getBoundingClientRect().bottom));
        const portrait = await thumbnail.boundingBox();
        assert(portrait.height > landscape.height && Math.abs(portrait.width / portrait.height - 9 / 16) < 0.02);

        await page.mouse.move(0, 0);
        await popover.waitFor({ state: "hidden" });
        const longProject = page.getByRole("button", { name: `Open project: ${longProjectTitle}`, exact: true });
        assert.equal(await longProject.getAttribute("data-dashboard-key"), `${endYear}::${longProjectName}`);
        await longProject.hover(projectNumber);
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
        await project.hover(projectNumber);
        assert.equal(await thumbnail.isVisible(), true);
        await title.filter({ hasText: new RegExp(`^Sample project ${startYear}$`) }).waitFor();
        await page.waitForLoadState("networkidle");
        assert.deepEqual(analyticsEvents.slice(priorEventCount), [{ type: "visit" }]);
        const viewRecorded = page.waitForResponse((response) =>
            new URL(response.url()).pathname === "/ws/analytics/events" &&
            response.request().postDataJSON()?.type === "project");
        // The bubble can cover neighboring labels, which retarget it as the pointer moves.
        const point = await project.locator(".project-label").evaluate((label) => {
            const row = label.getBoundingClientRect();
            const bubble = document.querySelector(".project-thumbnail-popover").getBoundingClientRect();
            return {
                x: (Math.max(row.left, bubble.left) + Math.min(row.right, bubble.right)) / 2,
                y: (Math.max(row.top, bubble.top) + Math.min(row.bottom, bubble.bottom)) / 2,
            };
        });
        await page.mouse.click(point.x, point.y);
        assert.equal((await viewRecorded).status(), 204);
        assert.deepEqual(analyticsEvents.slice(priorEventCount), [
            { type: "visit" }, { type: "project", year: startYear, name: `Sample project ${startYear}`, source: "hrjlhy.com" },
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
        return [...element.querySelectorAll(".project-thumbnail, .project-thumbnail-text")].every((part) => {
            const { left, top, right, bottom } = part.getBoundingClientRect();
            return left - frame.left >= 19 && frame.right - right >= 19 &&
                top - frame.top >= 13 && frame.bottom - bottom >= 13 &&
                insideCorner(left, top) && insideCorner(left, bottom) &&
                insideCorner(right, top) && insideCorner(right, bottom);
        });
    }), "The portrait thumbnail and text must fit inside the rounded bubble with room around them.");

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
    assert.equal(await bubble.$(".project-thumbnail-subtitle"), null, "A project without tags must clear the previous subtitle.");

    await page.mouse.move(0, 0);
    await page.locator(".project-thumbnail-popover").waitFor({ state: "hidden" });
}

async function verifyPortfolioCard(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", { reducedMotion: "no-preference" });
    try {
        const card = page.locator(".portfolio-card");
        const iframe = card.locator("iframe");
        const cover = card.locator(".card-front");
        const notice = page.locator(".playzone > .portfolio-notice");
        const checkFade = async () => {
            await iframe.waitFor({ state: "visible" });
            assert(await notice.isHidden());
            assert(await cover.isHidden(), "The automatic entrance must skip the icon cover.");
            assert.equal(await iframe.evaluate(element => getComputedStyle(element).animationName), "none");
            const timing = await card.evaluate(async element => {
                const style = getComputedStyle(element);
                const fade = element.getAnimations().find(animation => animation.animationName === "iframeFadeIn");
                if (fade) await fade.finished;
                return [style.animationName, Math.round(parseFloat(style.animationDuration) * 1000)];
            });
            assert.deepEqual(timing, ["iframeFadeIn", 1333]);
            assert.equal(await iframe.evaluate(element => getComputedStyle(element).animationName), "none",
                "Finishing the initial fade must not restart the iframe animation.");
            await page.frameLocator(".portfolio-card iframe").getByRole("button", { name: "Portfolio" }).click();
        };
        await checkFade();
        const fades = await card.evaluateHandle(element => {
            const events = [];
            element.addEventListener("animationstart", event => {
                if (event.target.tagName !== "IFRAME") return;
                events.push([event.animationName, getComputedStyle(event.target).animationDuration,
                    element.matches(".is-turning")]);
            });
            element.addEventListener("transitionend", event => {
                if (event.target.matches(".card-front") && event.propertyName === "opacity") {
                    events.push(["cover", event.elapsedTime, getComputedStyle(event.target).opacity]);
                }
            });
            return events;
        });
        const preview = await card.boundingBox();
        const portfolioButton = await page.frameLocator(".portfolio-card iframe").getByRole("button").elementHandle();
        await portfolioButton.evaluate(button => {
            button.ownerDocument.body.style.height = "3000px";
            window.scrollTo(0, 310);
        });
        // Seek the browser's CSS animations together. No app callback should
        // be needed to switch faces, even when we seek across the midpoint.
        const sampleTurn = () => page.locator(".portfolio-card.is-turning").evaluate(element => {
            const deck = element.parentElement;
            const motions = deck.getAnimations({ subtree: true })
                .filter(motion => motion.animationName?.startsWith("preview"));
            const rotor = element.querySelector(".card-turn");
            const front = rotor.querySelector(".card-front");
            const back = rotor.querySelector(".card-back");
            const iframe = element.querySelector("iframe");
            const flip = motions.find(motion => motion.effect.target === rotor);
            const { duration, delay } = flip.effect.getTiming();
            const end = Math.max(...motions.map(motion => motion.effect.getComputedTiming().endTime));
            const bounds = face => {
                const { x, y, width, height } = face.getBoundingClientRect();
                return { x, y, width, height };
            };
            const sample = time => {
                for (const motion of motions) motion.currentTime = time;
                return { front: bounds(front), back: bounds(back) };
            };
            const timing = motions.map(motion => {
                const { duration, delay } = motion.effect.getTiming();
                const frames = motion.effect.getKeyframes();
                return {
                    name: motion.animationName, duration, delay,
                    angles: frames.map(step => step.rotate ?? step.transform?.match(/rotateY\((-?[\d.]+)deg\)/)?.[1]),
                };
            });
            const result = {
                timing, preserve3d: getComputedStyle(rotor).transformStyle,
                frameBoxes: iframe.getClientRects().length,
                cover: front.querySelector(".card-icon.has-image img")?.getAttribute("src"),
                hiddenBacks: [front, back].every(face => getComputedStyle(face).backfaceVisibility === "hidden"),
                start: sample(0), before: sample(delay + duration / 4),
                edge: sample(delay + duration / 2), after: sample(delay + duration * 0.75),
                end: sample(end - 0.1),
            };
            for (const motion of motions) motion.currentTime = 0;
            return result;
        });
        const near = (actual, expected) => assert(Math.abs(actual - expected) < 1,
            `Expected ${expected} within one pixel or millisecond, got ${actual}`);
        function sameBounds(actual, target) {
            for (const key of ["x", "y", "width", "height"]) near(actual[key], target[key]);
        }
        await page.mouse.click(2, 2);
        const closing = await sampleTurn();
        await page.locator(".portfolio-card:not(.active):not(.is-turning)").waitFor();
        await notice.waitFor();
        assert.match(await notice.textContent(), /not connected to live company systems\./);
        assert.equal(await notice.evaluate((element) => getComputedStyle(element).transitionProperty.includes("opacity")), true);
        await card.evaluate((element) => element.scrollIntoView({ block: "center", inline: "center" }));
        assert.deepEqual(await page.locator(".mainFrame").evaluate((element) => [element.scrollLeft, element.scrollTop]), [0, 0],
            "The oversized back must not move the gallery when brought into focus.");
        const back = await card.boundingBox();
        const { width, height } = page.viewportSize();
        const originalWidth = 101.25 * Math.min(width / 160, height / 100) * 1.3;
        assert(Math.abs(back.width - originalWidth) < 1 && Math.abs(back.height - back.width * 1.5) < 1,
            "The portrait back must retain the original scaled width.");
        const rims = await card.evaluate((element) => {
            const mask = element.querySelector(".iframe-mask");
            function measureRim() {
                const face = element.matches(".is-turning") ? element.querySelector(".card-back") : element;
                const outer = face.getBoundingClientRect();
                const ink = mask.getBoundingClientRect();
                const frame = getComputedStyle(face);
                const fill = getComputedStyle(mask);
                const trim = getComputedStyle(mask, "::before");
                const inner = getComputedStyle(mask, "::after");
                const radius = (style) => parseFloat(style.borderTopLeftRadius);
                return {
                    gaps: [ink.left - outer.left, outer.right - ink.right, ink.top - outer.top, outer.bottom - ink.bottom],
                    centers: [radius(frame), parseFloat(fill.left) + radius(fill),
                        parseFloat(fill.left) + parseFloat(trim.left) + radius(trim)],
                    repeat: fill.borderImageRepeat,
                    continuous: inner.borderStyle === "solid" && parseFloat(inner.borderWidth) > 0,
                };
            }
            const resting = measureRim();
            mask.click();
            if (!element.matches(".is-turning")) throw new Error("Expected a cancellable opening turn.");
            const opening = measureRim();
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            return [resting, opening];
        });
        for (const { gaps, centers, repeat, continuous } of rims) {
            assert(gaps.every((gap) => gap > 0 && Math.abs(gap - gaps[0]) < 1),
                "The glass rim must stay even on the resting and preview-sized card backs.");
            assert(centers.every((center) => Math.abs(center - centers[0]) < 1),
                "The glass, ink and white trim must share the same corner center.");
            assert.equal(repeat, "round", "The border must fit whole rings along each edge.");
            assert(continuous, "The inner line must be a single border independent of the repeated rings.");
        }
        assert.deepEqual(await card.boundingBox(), back, "Cancelling a turn must restore the resting card size and position.");
        assert.equal(await card.evaluate((element) => element.parentElement.getAnimations().length), 0);
        await page.mouse.click(back.x + back.width / 2, back.y + 120);
        const opening = await sampleTurn();
        await notice.waitFor({ state: "hidden" });
        await page.locator(".portfolio-card.active:not(.is-turning)").waitFor();
        sameBounds(await card.boundingBox(), preview);
        sameBounds(closing.start.front, preview);
        sameBounds(closing.start.back, preview);
        sameBounds(closing.end.back, back);
        near(closing.before.front.height, preview.height);
        near(closing.after.back.height, preview.height);
        near(opening.start.back.width, preview.height);
        near(opening.start.back.height, preview.width);
        near(opening.start.back.y, back.y);
        near(opening.start.back.x + opening.start.back.width / 2, back.x + back.width / 2);
        sameBounds(opening.end.front, preview);

        for (const [turn, speed] of [[opening, 1], [closing, 1.5]]) {
            assert.equal(turn.frameBoxes, 0, "The live iframe must not participate in the 3D turn.");
            assert.equal(turn.cover, "/resources/project-icons/portfolio.ico");
            assert.equal(turn.preserve3d, "preserve-3d");
            assert(turn.hiddenBacks);
            near(turn.edge.front.width, 0);
            near(turn.edge.back.width, 0);
            const flips = turn.timing.filter(({ name }) => name.startsWith("previewFlip"));
            assert.equal(flips.length, 1, "One continuous CSS animation must cross the edge.");
            const [flip] = flips;
            const spin = turn.timing.find(({ name }) => name.startsWith("previewSpin"));
            const travel = turn.timing.find(({ name }) => name.startsWith("previewTravel"));
            assert.deepEqual(flip.angles, turn === opening ? ["0", "-90", "-180"] : ["180", "90", "0"]);
            assert.deepEqual(spin.angles, turn === opening ? ["0deg", "90deg"] : ["-90deg", "0deg"]);
            near(spin.duration, 680 / 1.5 / speed);
            near(flip.duration, spin.duration / 0.75);
            near(flip.delay, turn === opening ? 500 : 0);
            near(spin.delay, turn === opening ? 0 : 500 / speed);
            near(travel.duration, spin.duration);
            near(travel.delay, spin.delay);
            const resize = turn.timing.find(({ name }) => name === "previewRestoreSize");
            if (turn === closing) {
                near(resize.delay, flip.duration);
                near(resize.delay + resize.duration, spin.delay + spin.duration);
            } else {
                assert.equal(resize, undefined);
            }
        }
        await cover.waitFor({ state: "hidden" });
        assert.equal(await iframe.evaluate(element => getComputedStyle(element).animationName), "cardContentIn");
        assert.deepEqual(await fades.jsonValue(), [
            ["cardContentOut", "0.2s", false], ["cover", 0.2, "1"],
            ["cardContentIn", "0.2s", false], ["cover", 0.2, "0"],
        ], "Both crossfades must run separately from the 3D turns.");
        assert.equal(await portfolioButton.evaluate(() => window.scrollY), 310, "Reopening must retain the preview scroll position.");
        // The wide layout uses a different preview anchor. Resize during
        // keyboard opening to ensure the turn follows it without stale offsets.
        await page.setViewportSize({ width: 2400, height: 800 });
        const widePreview = await card.boundingBox();
        await page.keyboard.press("Escape");
        const wideClose = await sampleTurn();
        await notice.waitFor();
        sameBounds(wideClose.start.back, widePreview);
        sameBounds(wideClose.end.back, await card.boundingBox());
        await card.focus();
        await page.keyboard.press("Enter");
        await page.locator(".portfolio-card.is-turning").waitFor();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.locator(".portfolio-card.active:not(.is-turning)").waitFor();
        sameBounds(await card.boundingBox(), preview);
        assert(await portfolioButton.evaluate(button => button.isConnected), "Flipping must preserve the live iframe.");
        await page.reload({ waitUntil: "domcontentloaded" });
        await checkFade();
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }
    console.log("The portfolio fades in directly on load and refresh, with cover crossfades only on manual turns.");
}

async function verifyProjectBubbleSelection(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", { reducedMotion: "no-preference", colorScheme: "dark" });
    let releasePreview;
    const pendingPreview = new Promise(resolve => { releasePreview = resolve; });
    try {
        await dismissInitialPortfolio(page);
        const originalBubble = await page.locator(".projectList > .project-cell-blob").elementHandle();
        const readBubble = (element) => {
            const { background, boxShadow } = getComputedStyle(element);
            return { background, boxShadow };
        };
        const originalLook = await originalBubble.evaluate(readBubble);
        assert.match(originalLook.background, /rgba\(247, 248, 255, 0\.6\)/, "The night bubble should use a translucent fill.");
        await page.emulateMedia({ colorScheme: "light" });
        await page.locator('html[data-gallery-theme="light"]').waitFor({ state: "attached" });
        assert.equal((await originalBubble.evaluate(readBubble)).boxShadow, originalLook.boxShadow,
            "The night bubble should retain the daytime highlights and shadows.");
        await page.emulateMedia({ colorScheme: "dark" });
        await page.locator('html[data-gallery-theme="dark"]').waitFor({ state: "attached" });
        await verifyProjectBubbleTracking(page, originalBubble);
        const project = page.getByRole("button", { name: `Open project: ${longProjectTitle}`, exact: true });
        const popover = page.locator(".project-thumbnail-popover");
        await project.hover();
        const waitForVisibleBubble = () => page.waitForFunction(() => {
            const element = document.querySelector(".project-thumbnail-popover.is-visible");
            return element && Number(getComputedStyle(element).opacity) >= 0.98;
        });
        await waitForVisibleBubble();
        const nightLook = await popover.evaluate(readBubble);
        assert.match(nightLook.background, /radial-gradient/);
        assert.match(nightLook.background, /rgba\(235, 243, 255, 0\.4\)/, "The night preview should have a lighter glass tint.");
        assert.match(nightLook.boxShadow, /inset/);
        assert.notEqual(nightLook.boxShadow, originalLook.boxShadow);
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
        assert.equal(await popover.locator(".project-thumbnail-subtitle").textContent(), "Long title · Project preview");
        const snapshot = await page.evaluateHandle((originalBubble) => {
            const result = {};
            const showcase = document.querySelector("div.projectShowcase");
            const sequence = new MutationObserver(() => {
                const card = showcase.querySelector(".flip-card:not(.portfolio-card)");
                if (!card) return;
                const year = card.parentElement.dataset.year;
                const blank = card.querySelector("iframe").getAttribute("src") === "about:blank";
                if (year && blank && card.matches(".is-preparing:not(.active)") &&
                    getComputedStyle(card).visibility === "visible" &&
                    getComputedStyle(card.querySelector(".iframe-mask")).display !== "none") {
                    result.backYear = year;
                }
                if (!blank) {
                    result.atLoad = {
                        rippling: showcase.matches(".is-rippling, .year-color-rippling"),
                        turning: card.classList.contains("is-turning"),
                        linkHidden: document.querySelector(".preview-project-link").hidden,
                    };
                    sequence.disconnect();
                }
            });
            sequence.observe(showcase, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-year", "src"] });
            originalBubble.addEventListener("click", ({ clientX, clientY }) => {
                result.click = { x: clientX, y: clientY };
            }, { capture: true, once: true });
            return result;
        }, originalBubble);
        await page.route(origin + bubblePreviewPath, async route => {
            await pendingPreview;
            await route.continue();
        });
        const navigation = page.waitForRequest((request) => request.isNavigationRequest() && request.url() === origin + bubblePreviewPath);
        await popover.click();
        const { click, center } = await snapshot.evaluate(({ click }) => new Promise((resolve) => {
            requestAnimationFrame(() => {
                const { left, top } = document.querySelector("div.projectShowcase").getBoundingClientRect();
                const wave = document.querySelector("#project-ripple-image");
                const center = {
                    x: left + Number(wave.getAttribute("x")) + Number(wave.getAttribute("width")) / 2,
                    y: top + Number(wave.getAttribute("y")) + Number(wave.getAttribute("height")) / 2,
                };
                resolve({ click, center });
            });
        }));
        assert(click && Math.hypot(click.x - center.x, click.y - center.y) < 1,
            `The ripple must start at the actual bubble click. ${JSON.stringify({ click, center })}`);
        assert(await originalBubble.evaluate((element) =>
            !element.classList.contains("is-visible") && element.getAnimations().every((animation) =>
                animation.effect.getKeyframes().every((frame) => !frame.transform && !frame.width && !frame.height))),
        "Selection should fade the thumbnail in place without flying it to the card.");
        const wrapper = page.locator(".iframes > .iframe-wrapper.active:not(.is-turning)");
        await navigation;
        await wrapper.waitFor();
        const cover = wrapper.locator(".card-front");
        assert(await cover.isVisible(), "A slow preview must keep its cover after the turn.");
        assert.equal(await cover.evaluate(el => getComputedStyle(el).borderRadius),
            await wrapper.evaluate(el => getComputedStyle(el).borderRadius));
        assert.equal(await cover.locator("strong").textContent(), longProjectTitle);
        assert.equal(await cover.locator(".card-icon").getAttribute("data-thumbnail-label"), "AL");
        assert(await wrapper.locator("iframe").isHidden());
        assert(await page.locator(".preview-project-link").isHidden());
        releasePreview();
        await wrapper.locator("iframe").waitFor();
        await cover.waitFor({ state: "hidden" });
        assert.equal(await snapshot.evaluate((result) => result.backYear), String(endYear));
        assert.deepEqual(await snapshot.evaluate((result) => result.atLoad), {
            rippling: false, turning: true, linkHidden: true,
        });
        assert(await originalBubble.evaluate((element) => element.isConnected), "The original bubble remains available for the next hover.");
        assert.match(await wrapper.getAttribute("class"), /\beffect-ready\b/);
        assert.equal(await wrapper.getAttribute("data-dashboard-key"), `${endYear}::${longProjectName}`);
        assert(await wrapper.locator("iframe.mobile").count(), "The portrait iframe remains selected by the original name.");
        assert.equal(await page.locator(".architecture-bg-body svg").count(), 0,
            "A single preview should not render a hidden architecture diagram.");

        const minimumAlpha = await page.evaluate(async () => {
            const filter = document.querySelector("#project-ripple-filter").cloneNode(true);
            const wave = filter.querySelector("feImage");
            for (const attribute of ["x", "y"]) wave.setAttribute(attribute, "32");
            for (const attribute of ["width", "height"]) wave.setAttribute(attribute, "192");
            filter.querySelector("feDisplacementMap").setAttribute("scale", "24");
            // The ripple crosses a flat, opaque surface, away from its own edges.
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
                <defs>${filter.outerHTML}</defs>
                <rect width="256" height="256" fill="#ddd" filter="url(#${filter.id})" />
            </svg>`;
            const image = new Image();
            image.src = "data:image/svg+xml," + encodeURIComponent(svg);
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 256;
            const context = canvas.getContext("2d");
            context.drawImage(image, 0, 0);
            const pixels = context.getImageData(24, 24, 208, 208).data;
            let minimum = 255;
            for (let alpha = 3; alpha < pixels.length; alpha += 4) minimum = Math.min(minimum, pixels[alpha]);
            return minimum;
        });
        assert(minimumAlpha >= 254, `The ripple rim must preserve the opacity of the surface. Minimum alpha: ${minimumAlpha}`);
        const link = page.locator(".preview-project-link");
        await link.waitFor();
        assert.equal((await link.textContent()).trim(), longProjectTitle);
        assert(await link.locator("svg").isVisible());
        assert.equal(await link.getAttribute("href"), origin + bubblePreviewPath + "&utm_source=hrjlhy.com");
        const preview = wrapper.locator("iframe");
        const bounds = await preview.boundingBox();
        const position = await link.boundingBox();
        assert(Math.abs(bounds.x - position.x) < 1 && position.y >= bounds.y + bounds.height - 1);
        assert(position.width <= bounds.width + 1 && position.y + position.height < page.viewportSize().height);
        assert.notEqual(await link.evaluate(el => getComputedStyle(el).textShadow), "none");
        assert.equal(await link.evaluate(el => getComputedStyle(el).textDecorationLine), "none");
        await link.hover();
        assert.equal(await link.evaluate(el => getComputedStyle(el).textDecorationLine), "underline");
        const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
        await tab.waitForLoadState("domcontentloaded");
        assert.equal(tab.url(), await link.getAttribute("href"));
        await tab.close();
        assert.deepEqual(await preview.boundingBox(), bounds, "Opening a project must not move or close its preview.");
        await page.keyboard.press("Escape");
        await link.waitFor({ state: "hidden" });
        await page.locator(".flip-card:not(.active):not(.is-turning)").waitFor();
        assert.deepEqual(errors, []);
        console.log("The bubble fades in place, then the static cover stays visible until the project loads.");
    } finally {
        releasePreview();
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
        const waitForVisit = () => page.waitForResponse((response) =>
            response.url() === origin + "/ws/analytics/events" && response.request().postDataJSON()?.type === "visit");
        const saved = waitForVisit();
        await page.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
        assert.equal((await saved).status(), 204);
        const visit = visitorVisits.at(-1);
        assert.equal(visit.device, "mobile");
        assert.match(visit.visitId, /^[0-9a-f-]{36}$/);
        assert.deepEqual(visit.arrival, { sourceDomain: null, entryProject: null });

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
        await expectPageTiming((event) => event.visitId === visit.visitId && event.segment === 0 &&
            !event.name && event.startedSeconds === 0 && event.visibleSeconds === 14);

        const params = new URLSearchParams({ noWebGPU: "", project: projects[0].name, year: String(startYear) });
        const shared = waitForVisit();
        await page.goto(`${origin}/?${params}`, {
            referer: "https://news.example/article?private=example", waitUntil: "domcontentloaded",
        });
        const sharedResponse = await shared;
        assert.equal(sharedResponse.status(), 204);
        assert.deepEqual(sharedResponse.request().postDataJSON().arrival, {
            sourceDomain: "news.example", project: projects[0].name, year: startYear,
        });
        assert.deepEqual(visitorVisits.at(-1).arrival, { sourceDomain: "news.example", entryProject: projects[0].name });
        const sharedId = visitorVisits.at(-1).visitId;
        const preview = page.getByRole("dialog", { name: projects[0].name });
        await preview.waitFor();
        await page.evaluate(() => { window.visitTestClock.now = 7000; });
        await preview.getByRole("button", { name: "Close project preview" }).tap();
        await preview.waitFor({ state: "hidden" });
        await expectPageTiming((event) => event.visitId === sharedId && event.name === projects[0].name &&
            event.year === startYear && event.visibleSeconds === 7);
        await page.evaluate(() => {
            window.visitTestClock.now = 12000;
            window.dispatchEvent(new Event("pagehide"));
        });
        await expectPageTiming((event) => event.visitId === sharedId && !event.name &&
            event.startedSeconds === 7 && event.visibleSeconds === 5);
        console.log("Visitor telemetry records source and entry, times the gallery and opened previews, and excludes hidden time.");

        async function expectPageTiming(predicate) {
            for (let attempt = 0; attempt < 50 && !visitorPageDurations.some(predicate); attempt++) {
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
            assert(visitorPageDurations.some(predicate), "The expected page duration must reach the server");
        }
    } finally {
        await page.close();
    }
}

async function touchSwipe(page, start, end, { fast = false, whileHeld } = {}) {
    const cdp = await page.context().newCDPSession(page);
    const begin = Date.now() / 1000;
    try {
        for (let step = 0; step <= 6; step++) {
            const x = start.x + (end.x - start.x) * step / 6;
            const y = start.y + (end.y - start.y) * step / 6;
            await cdp.send("Input.dispatchTouchEvent", {
                type: step ? "touchMove" : "touchStart",
                touchPoints: [{ x: Math.round(x), y: Math.round(y) }],
                ...(fast && { timestamp: begin + step * 0.01 }),
            });
        }
        await whileHeld?.();
        await cdp.send("Input.dispatchTouchEvent", {
            type: "touchEnd", touchPoints: [], ...(fast && { timestamp: begin + 0.07 }),
        });
    } finally {
        await cdp.detach();
    }
}

async function swipeTimeline(page, belt, { rotation = 0, ...options } = {}) {
    const box = await belt.boundingBox();
    assert(box, "The mobile belt must be visible to touch.");
    assert(await belt.evaluate((element) => element.clientWidth > element.clientHeight * 1.5),
        "The mobile belt must be laid out horizontally.");
    const point = (fraction) => ({
        x: box.x + box.width * (rotation ? 0.5 : fraction),
        y: box.y + box.height * (rotation === 90 ? fraction : rotation === -90 ? 1 - fraction : 0.5),
    });
    await touchSwipe(page, point(0.78), point(0.20), options);
}

async function rotatePhone(cdp, type, angle) {
    const turned = angle % 180 !== 0;
    const { width, height } = phone.viewport;
    await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: turned ? height : width, height: turned ? width : height,
        deviceScaleFactor: 1, mobile: true,
        screenOrientation: { type, angle },
    });
}

async function verifyBubbleFilm(bubble) {
    const texture = bubble.locator(".bubble-film canvas").last();
    assert(await texture.evaluate(canvas => {
        const animation = canvas.getAnimations().find(a => a.animationName === "filmCurrent");
        if (canvas.width > 320 || canvas.height > 320) return false;
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) return !animation;
        if (!animation) return false;
        const { delay, duration } = animation.effect.getTiming();
        const steps = Number(getComputedStyle(canvas).animationTimingFunction.match(/steps\((\d+)/)?.[1]);
        const original = animation.currentTime;
        const sample = ms => {
            animation.currentTime = delay + 2 * duration + ms;
            return Number(getComputedStyle(canvas).opacity);
        };
        const first = sample(0);
        const later = sample(duration * 0.5);
        animation.currentTime = original;
        return steps === 24 * duration / 1000 && Math.abs(later - first) > 0.1 &&
            animation.effect.getKeyframes().every(frame => !frame.transform.includes("rotate"));
    }), "Only the bounded film textures should blend in place at 24 FPS, and stop with reduced motion.");
}

async function verifyBubbleOpacity(bubble, theme) {
    const opacity = await bubble.evaluate(async element => {
        await Promise.all(element.getAnimations({ subtree: true })
            .filter(animation => animation.transitionProperty === "opacity")
            .map(animation => animation.finished));
        const content = [element, ...element.querySelectorAll(".inner, .line, [role=progressbar]")];
        return {
            diameter: parseFloat(getComputedStyle(element).width),
            film: Number(getComputedStyle(element.querySelector(".bubble-film")).opacity),
            glass: Number(getComputedStyle(element, "::before").opacity),
            opaqueContent: content.every(node => getComputedStyle(node).opacity === "1"),
        };
    });
    const max = theme === "dark" ? 0.60 : 0.30;
    const diameter = Math.min(300, Math.max(60, opacity.diameter));
    const expected = max - 0.10 * (diameter - 60) / 240;
    assert(Math.abs(opacity.film - expected) < 0.0001,
        `Expected ${expected} film opacity at ${diameter}px in ${theme}, got ${opacity.film}`);
    assert(opacity.glass === 1 && opacity.opaqueContent,
        "Only the bubble film should change opacity with size and theme.");
}

async function verifyMobileTitleEffects(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", {
        ...phone, reducedMotion: "no-preference", colorScheme: "dark",
    });
    try {
        const title = page.locator(".mainFrame > .title > p.title");
        const firework = page.locator(".rainbow-firework-layer .rainbow-curve path").first();
        const bubbles = page.locator(".contact-dock .title-bubble");

        await title.tap();
        await firework.waitFor();
        const burst = await firework.evaluate((path) => {
            const length = path.getTotalLength();
            const matrix = path.getScreenCTM();
            return {
                length,
                stroke: parseFloat(getComputedStyle(path).strokeWidth),
                origin: path.getPointAtLength(0).matrixTransform(matrix).y,
                tip: path.getPointAtLength(length).matrixTransform(matrix).y,
            };
        });
        assert(burst.length > 38 && burst.stroke >= 2);
        assert(burst.tip >= 0 && burst.tip < burst.origin, "The mobile firework must rise inside the viewport.");
        await page.waitForFunction(() => [...document.querySelectorAll(".rainbow-curve path")]
            .some((path) => parseFloat(path.style.strokeDasharray) > 2));
        const spark = page.locator(".rainbow-firework-layer .rainbow-dot").first();
        assert(await spark.evaluate((dot, originY) => {
            const bounds = dot.getBoundingClientRect();
            return bounds.top >= 0 && bounds.bottom < originY;
        }, burst.origin));

        for (let count = 0; count < 3; count++) await title.tap();
        assert.equal(await bubbles.count(), 0, "The bubble should still appear on every fifth title tap.");
        await title.tap();
        const intro = page.locator(".bubble.show").filter({ hasText: "My name is Jack Hao." });
        await intro.waitFor();
        await verifyBubbleFilm(intro);
        await verifyBubbleOpacity(intro, "dark");
        assert(await intro.evaluate((bubble) => Number.parseFloat(getComputedStyle(bubble).width) >= 170 &&
            Number.parseFloat(getComputedStyle(bubble.querySelector(".line")).fontSize) >= 16));
        const readBubbleColors = () => intro.evaluate((bubble) => ({
            glass: getComputedStyle(bubble, "::before").backgroundImage,
            text: getComputedStyle(bubble.querySelector(".line")).color,
        }));
        const nightBubble = await readBubbleColors();
        assert.match(nightBubble.glass, /radial-gradient/);
        assert.equal(nightBubble.text, "rgb(248, 250, 255)");
        await page.emulateMedia({ colorScheme: "light" });
        await page.locator('html[data-gallery-theme="light"]').waitFor({ state: "attached" });
        await verifyBubbleOpacity(intro, "light");
        assert.deepEqual(await readBubbleColors(), nightBubble, "The bubble glass and text colors should match in both themes.");

        const cdp = await page.context().newCDPSession(page);
        await rotatePhone(cdp, "landscapePrimary", 90);
        await page.locator('html[data-portrait-rotation="90"]').waitFor({ state: "attached" });
        for (let count = 0; count < 5; count++) await title.tap();
        const email = page.locator('.bubble.show a[href^="mailto:"]');
        await email.waitFor();
        assert(await email.evaluate((link) => {
            const bounds = link.closest(".bubble").getBoundingClientRect();
            const style = getComputedStyle(link);
            return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight &&
                parseFloat(style.fontSize) >= 12 && style.pointerEvents === "auto";
        }));
        assert.deepEqual(errors, []);
        await intro.waitFor({ state: "detached", timeout: 9000 });
        console.log("Phone title taps show a readable contact bubble that disperses after its lifetime, including after rotation.");
    } finally {
        await page.close();
    }
}

function mobileSampleProject(page, year) {
    return page.locator(".mobile-project-list")
        .getByRole("button", { name: `Open project: Sample project ${year}`, exact: true });
}

async function waitForMobileYear(page, year) {
    await page.getByRole("heading", { name: String(year), level: 2, exact: true }).waitFor();
    await mobileSampleProject(page, year).waitFor();
}

async function verifyConceptReveal(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", { reducedMotion: "no-preference" });
    try {
        await page.locator(".hotzone-list > li").first().waitFor();
        const article = page.locator(".mailboxSlot");
        const idleMs = 120_000;
        const openMs = 25_000;
        const closeMs = 5_000;
        const sampleMs = 6500;
        const foregroundOpacity = () => article.evaluate((sheet) => {
            const groups = [".title", ".timelineBelt", ".projectShowcase"].map(selector =>
                getComputedStyle(sheet.parentElement.querySelector(":scope > " + selector)));
            const layer = Number(getComputedStyle(sheet).zIndex);
            return groups.every(style => Number(style.zIndex) > layer && style.visibility === "visible" &&
                style.opacity === groups[0].opacity) ? Number(groups[0].opacity) : null;
        });
        assert.equal(await article.locator("img").count(), 0, "Keep the drawing off the startup path.");
        assert.equal(await article.locator("[itemprop=featureList] dd").count(), 6);
        await page.clock.install({ time: new Date("2026-06-15T12:00:00Z") });
        await page.clock.pauseAt(new Date("2026-06-15T12:00:02Z"));
        await page.mouse.move(48, 40);
        await page.clock.fastForward(idleMs - 15_001);
        assert.equal(await article.locator("img").count(), 0, "Wait until the last 15 seconds to load the drawing.");
        await page.clock.fastForward(14_901);
        await article.locator("img").evaluate((image) => image.decode());
        assert.equal(await article.getAttribute("class"), "mailboxSlot");
        assert.equal(await foregroundOpacity(), 1);
        await page.clock.fastForward(100);
        await page.clock.fastForward(sampleMs);
        const openingOpacity = await foregroundOpacity();
        assert(openingOpacity > 0.1 && openingOpacity < 1);
        assert(await page.locator(".gallery-theme-toggle svg").first().isHidden());
        assert(await article.evaluate((node) => {
            const artwork = node.querySelector(".conceptDesign");
            const rim = node.querySelector(".mainFrame-reveal-canvas");
            const edge = document.querySelector("#concept-edge");
            const stroke = document.querySelector("#concept-rim use");
            const gl = node.querySelector(".concept-light").getContext("webgl2");
            const { clipPath, maskImage } = getComputedStyle(node);
            return clipPath.includes("concept-opening") && maskImage.includes(artwork.currentSrc) &&
                getComputedStyle(rim.parentElement).maskImage.includes("concept-rim") &&
                stroke.getAttribute("href") === "#concept-edge" && stroke.getAttribute("stroke-width") === "16" &&
                getComputedStyle(edge).vectorEffect === "non-scaling-stroke" &&
                node.querySelectorAll('.concept-shadow use[href="#concept-edge"]').length > 0 &&
                (!gl || (gl.getParameter(gl.CURRENT_PROGRAM) && gl.getError() === gl.NO_ERROR)) &&
                !node.classList.contains("is-readable");
        }), "The moving shadow should follow both the opening and the torn parchment.");
        await page.clock.fastForward(openMs - sampleMs + 100);
        assert(await article.evaluate((node) => node.classList.contains("is-readable")));
        assert.equal(await foregroundOpacity(), 0.1, "The gallery must stay faintly visible above the drawing.");
        for (const [width, height] of [[1440, 900], [1024, 768], [768, 510], [1920, 860]]) {
            await page.setViewportSize({ width, height });
            await page.clock.runFor(32);
            const margins = await page.locator(".mainFrame").evaluate((frame) => {
                const { top, left, right, bottom } = frame.getBoundingClientRect();
                return [top, left, innerWidth - right, innerHeight - bottom];
            });
            assert(margins.every(gap => gap > 0 && Math.abs(gap - margins[0]) < 0.1),
                `The frame must have four equal margins at ${width}×${height}.`);
            assert(await article.evaluate((node) => {
                const sheet = node.querySelector(".concept-sheet");
                const paper = sheet.getBoundingClientRect();
                const header = sheet.querySelector("header").getBoundingClientRect();
                const intro = sheet.querySelector("[itemprop=description]").getBoundingClientRect();
                if (intro.left <= paper.left || intro.left !== header.left || intro.right !== header.right) return false;
                return [...sheet.querySelectorAll("dd")].every((dd) => {
                    const text = dd.getBoundingClientRect();
                    return text.bottom <= paper.bottom && text.bottom <= dd.parentNode.getBoundingClientRect().bottom + 1 &&
                        dd.scrollWidth <= dd.clientWidth;
                });
            }), `The complete design notes must fit on one page at ${width}×${height}.`);
        }
        const slot = await page.locator(".concept-mailbox").boundingBox();
        const x = slot.x + slot.width / 2, y = slot.y + slot.height / 2;
        await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.click(x, y);
        const field = page.locator(".mailbox-form input");
        assert(await field.evaluate(input => input === document.activeElement));
        await page.mouse.move(310, 380);
        await page.clock.fastForward(1000);
        assert.equal(await foregroundOpacity(), 0.1);
        await field.fill("+1 (810) 555-0180");
        await page.mouse.click(310, 380);
        await page.locator(".mailbox-form [role=status]").filter({ hasText: "Thank you" }).waitFor();
        assert.equal(contacts[0].contact, "+1 (810) 555-0180");
        await page.clock.fastForward(1600);
        await page.mouse.move(18, 16);
        await page.clock.fastForward(300);
        const closingOpacity = await foregroundOpacity();
        assert(closingOpacity > 0.1 && closingOpacity < 1);
        await page.clock.fastForward(3200);
        const turningOpacity = await foregroundOpacity();
        assert(turningOpacity > closingOpacity);
        await page.clock.fastForward(500);
        assert(await foregroundOpacity() < turningOpacity, "A stationary pointer reopens the drawing.");
        await page.keyboard.press("Escape");
        await page.clock.fastForward(closeMs + 100);
        assert.equal(await article.getAttribute("class"), "mailboxSlot");
        assert.equal(await foregroundOpacity(), 1);
        assert(await page.locator(".hotzone-list").isVisible());
        await page.mouse.move(48, 40);
        await page.clock.fastForward(idleMs);
        await page.clock.fastForward(sampleMs);
        assert.equal(await foregroundOpacity(), openingOpacity);
        await page.keyboard.press("Escape");
        await page.clock.fastForward(300);
        assert(await foregroundOpacity() > openingOpacity);
        await page.clock.fastForward(closeMs - 300 + 100);
        assert.equal(await foregroundOpacity(), 1);
        assert.equal(await article.getAttribute("class"), "mailboxSlot");
        assert.deepEqual(errors, []);
        console.log("The idle reveal follows the torn drawing, fits the notes on one page and restores the gallery.");
    } finally {
        await page.close();
    }
}

async function verifyGalleryTheme(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU");
    try {
        const toggle = page.getByRole("button", { name: "Dark mode", exact: true });
        const sun = toggle.locator(".gallery-theme-sun");
        const moon = toggle.locator(".gallery-theme-moon");
        const theme = (value) => page.locator(`html[data-gallery-theme="${value}"]`);
        await sun.waitFor();
        assert(await toggle.evaluate((button) => {
            const { right, bottom } = button.getBoundingClientRect();
            return innerWidth - right <= 24 && innerHeight - bottom <= 24;
        }));
        assert(await toggle.evaluate((button) => {
            const { backgroundColor, backgroundImage, borderWidth } = getComputedStyle(button);
            return backgroundColor === "rgba(0, 0, 0, 0)" && backgroundImage === "none" && borderWidth === "0px" &&
                [...button.querySelectorAll("svg")].every((icon) => {
                    const { strokeWidth, filter } = getComputedStyle(icon);
                    return parseFloat(strokeWidth) > 2 && filter.match(/drop-shadow\(/g)?.length === 1;
                });
        }), "The desktop theme switch should have thick strokes, a single glow and a transparent hit area.");
        const card = page.locator(".iframes > .iframe-wrapper").first();
        const cardBackground = () => card.evaluate((element) => getComputedStyle(element).backgroundImage);
        const lightCard = await cardBackground();
        await page.emulateMedia({ colorScheme: "dark" });
        await theme("dark").waitFor({ state: "attached" });
        await moon.waitFor();
        assert.equal(await moon.isVisible(), true);
        assert.equal(await sun.isVisible(), false);
        assert.equal(await cardBackground(), lightCard, "The desktop cards must keep their light styling.");

        assert.equal(await moon.evaluate((icon) => getComputedStyle(icon).transitionProperty), "none");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const iconTransitions = await toggle.evaluate((button) => {
            const icons = [...button.querySelectorAll("svg")];
            const styles = icons.map((icon) => getComputedStyle(icon).opacity);
            button.click();
            return icons.map((icon, index) => ({
                from: styles[index],
                properties: icon.getAnimations().map((animation) => animation.transitionProperty),
            }));
        });
        assert.deepEqual(iconTransitions.map(({ from }) => from), ["0", "1"]);
        assert(iconTransitions.every(({ properties }) => properties.includes("opacity") && properties.includes("transform")));
        await moon.waitFor({ state: "hidden" });
        await theme("light").waitFor({ state: "attached" });
        await page.reload({ waitUntil: "domcontentloaded" });
        await sun.waitFor();
        assert.equal(await theme("light").count(), 1, "The desktop choice survives a reload.");
        await toggle.click();
        await theme("dark").waitFor({ state: "attached" });
        await page.emulateMedia({ colorScheme: "light" });
        await theme("light").waitFor({ state: "attached" });
        assert.deepEqual(errors, []);
    } finally {
        await page.close();
    }

    const clockPage = await browser.newPage({ ...phone, timezoneId: "UTC" });
    try {
        await clockPage.route(/^https?:\/\//, (route) =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await clockPage.addInitScript(() => {
            const matchMedia = window.matchMedia.bind(window);
            window.matchMedia = (query) => matchMedia(query.includes("prefers-color-scheme") ? "not all" : query);
        });
        await clockPage.clock.install({ time: new Date("2026-06-15T17:59:55Z") });
        await clockPage.clock.pauseAt(new Date("2026-06-15T17:59:59Z"));
        await clockPage.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
        assert.equal(await clockPage.locator("html").getAttribute("data-gallery-theme"), "light");
        await clockPage.clock.runFor(1100);
        assert.equal(await clockPage.locator("html").getAttribute("data-gallery-theme"), "dark");
        await clockPage.clock.fastForward(12 * 60 * 60 * 1000);
        assert.equal(await clockPage.locator("html").getAttribute("data-gallery-theme"), "light");
    } finally {
        await clockPage.close();
    }

    for (const colorScheme of ["light", "dark"]) {
        const loadingPage = await browser.newPage({
            colorScheme, reducedMotion: colorScheme === "dark" ? "reduce" : "no-preference",
        });
        let releaseProjects;
        const projectsReleased = new Promise((resolve) => { releaseProjects = resolve; });
        let releasePreview;
        const previewReleased = new Promise((resolve) => { releasePreview = resolve; });
        try {
            await loadingPage.route(/^https?:\/\//, (route) =>
                new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
            await loadingPage.route("https://www.hrjlhy.com/index_old.html", async (route) => {
                await previewReleased;
                await route.fulfill({ contentType: "text/html", body: "<h1>Portfolio</h1>" });
            });
            await loadingPage.routeWebSocket((url) => url.pathname === "/ws", (socket) => {
                const server = socket.connectToServer();
                server.onMessage(async (message) => {
                    await projectsReleased;
                    socket.send(message);
                });
            });
            await loadingPage.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
            const progress = loadingPage.getByRole("progressbar", { name: "Loading projects" });
            await progress.filter({ hasText: /^[2-9]\d%$/ }).waitFor();
            assert(await progress.evaluate((bar) => {
                const bubble = bar.parentElement;
                const style = getComputedStyle(bubble, "::before");
                return bubble.offsetWidth === bubble.offsetHeight && style.backgroundImage.includes("radial-gradient") &&
                    style.boxShadow.includes("inset") && bar.textContent === bar.getAttribute("aria-valuenow") + "%";
            }), "Project progress must appear in a round, highlighted bubble.");
            const loadingBubble = loadingPage.locator(".project-data-status");
            await verifyBubbleFilm(loadingBubble);
            await verifyBubbleOpacity(loadingBubble, colorScheme);
            const card = loadingPage.locator(".iframes > .iframe-wrapper").first();
            const cover = card.locator(".card-front");
            assert(await card.isHidden(), "A pending portfolio must wait for its iframe before fading in.");
            assert(await cover.isHidden());
            assert(await card.locator("iframe").isHidden());
            assert(await card.locator(".iframe-mask").isHidden(), "The back must never flash during initial loading.");
            const background = () => card.evaluate((element) => {
                const { backgroundColor, backgroundImage } = getComputedStyle(element);
                return { backgroundColor, backgroundImage };
            });
            const before = await background();
            assert.match(before.backgroundImage, /radial-gradient.*linear-gradient/);
            assert.equal(before.backgroundColor, "rgba(238, 240, 240, 0.36)");
            if (colorScheme === "dark") {
                await dismissInitialPortfolio(loadingPage);
                const back = await card.boundingBox();
                await loadingPage.mouse.click(back.x + back.width / 2, back.y + 120);
            }
            releasePreview();
            await card.locator("iframe.show").waitFor();
            await cover.waitFor({ state: "hidden" });
            const preview = await card.elementHandle();
            assert(Number(await progress.getAttribute("aria-valuenow")) < 100);
            releaseProjects();
            await progress.filter({ hasText: /^100%$/ }).waitFor();
            assert.equal(await progress.getAttribute("aria-valuenow"), "100");
            assert(await loadingPage.locator(".hotzone-list > li").first().isVisible());
            const completedAt = Date.now();
            if (colorScheme === "light") {
                const popping = loadingPage.locator(".project-data-status.is-popping");
                await popping.waitFor();
                assert.equal(await popping.evaluate((element) => getComputedStyle(element, "::after").animationName),
                    "bubbleScatter");
            }
            await progress.waitFor({ state: "hidden" });
            assert(Date.now() - completedAt >= 400, "100% must remain visible for a readable interval.");
            assert.deepEqual(await background(), before, `The ${colorScheme} card edge must match before and after project data arrives.`);
            assert(await preview.evaluate((element) => element.isConnected && element.matches(".active:not(.is-turning)")),
                "The portfolio should open independently and remain visible when the list arrives.");
        } finally {
            releasePreview();
            releaseProjects();
            await loadingPage.close();
        }
    }
    console.log("Gallery themes follow the system or the local dawn and dusk schedule, with a persistent desktop switch.");
}

async function verifyMobileGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU&utm_source=resume", phone);
    try {
        await page.locator("html.mobile-gallery.no-webgpu").waitFor({ state: "attached" });
        assert.equal(await page.locator(".bg-mainframe-intro-video, .conceptDesign").count(), 0);
        const progress = page.getByRole("progressbar", { name: "Loading projects" });
        await progress.filter({ hasText: /^100%$/ }).waitFor();
        assert(await progress.evaluate((bar) => {
            const bubble = bar.parentElement;
            return getComputedStyle(bubble, "::before").backgroundImage.includes("radial-gradient") &&
                getComputedStyle(bubble).pointerEvents === "none";
        }), "Even a fast phone load must show 100% without blocking the timeline.");
        await progress.waitFor({ state: "hidden" });
        const belt = page.locator("div.timelineBelt");
        const fallback = belt.locator(".mobile-year-fallback");
        const header = page.locator(".mainFrame > .title");
        const title = header.locator("p.title");
        const groups = page.locator(".mobile-project-groups");
        const modal = page.locator("dialog.mobile-project-dialog");
        const allYears = page.getByRole("button", { name: "All years", exact: true });
        assert.equal(await title.textContent(), "Jack's Gallery");
        const readPageBackground = () => page.locator("html").evaluate((element) => {
            const { backgroundColor, backgroundImage } = getComputedStyle(element);
            return { backgroundColor, backgroundImage };
        });
        const pageBackground = await readPageBackground();
        assert.equal(pageBackground.backgroundColor, "rgb(224, 228, 244)");
        assert.match(pageBackground.backgroundImage, /linear-gradient\(/);
        assert.equal(await page.locator(".gallery-theme-toggle").isVisible(), false);
        await page.emulateMedia({ colorScheme: "dark" });
        await page.locator('html[data-gallery-theme="dark"]').waitFor({ state: "attached" });
        assert.equal((await readPageBackground()).backgroundColor, "rgb(23, 27, 46)");
        await page.emulateMedia({ colorScheme: "light" });
        await page.locator('html[data-gallery-theme="light"]').waitFor({ state: "attached" });
        await fallback.waitFor();
        assert.equal(await belt.locator("canvas.timelineBelt").isVisible(), false);
        assert.equal(await modal.isVisible(), false);
        await waitForMobileYear(page, initialMobileYear);
        const fallbackVisibility = await fallback.evaluate((list) => {
            const empty = list.cloneNode(false);
            list.after(empty);
            const whileEmpty = getComputedStyle(empty).display;
            empty.remove();
            const root = document.documentElement;
            root.classList.remove("no-webgpu");
            const whileLoadingModel = getComputedStyle(list).display;
            root.classList.add("no-webgpu");
            return { whileEmpty, whileLoadingModel };
        });
        assert.deepEqual(fallbackVisibility, { whileEmpty: "none", whileLoadingModel: "none" });
        for (const year of new Set([Math.max(startYear, endYear - 1), endYear, startYear])) {
            assert(await fallback.getByRole("button", { name: `Show projects from ${year}`, exact: true }).isVisible());
        }
        assert.equal(await fallback.locator('button[aria-pressed="true"]').getAttribute("data-year"), String(endYear));
        const fallbackInk = fallback.locator('button[aria-pressed="true"] .mobile-year-digits > span').first();
        assert.match(await fallbackInk.evaluate((element) => getComputedStyle(element).backgroundImage), /^linear-gradient/);
        const digits = fallback.locator(".mobile-year-digits > span").first();
        assert(await digits.evaluate((element) => parseFloat(getComputedStyle(element).fontSize)) > 28);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const headerEdges = await header.evaluate((header) => {
            const frame = header.parentElement.getBoundingClientRect();
            const title = header.getBoundingClientRect();
            const projects = header.parentElement.querySelector(".mobile-projects").getBoundingClientRect();
            return { left: title.left - frame.left, right: frame.right - title.right,
                leftOffset: title.left - projects.left, rightOffset: projects.right - title.right };
        });
        assert(Math.abs(headerEdges.left - headerEdges.right) < 1, "The mobile header must have equal side margins.");
        assert(Math.abs(headerEdges.leftOffset) < 1 && Math.abs(headerEdges.rightOffset) < 1,
            "The mobile header must align with both edges of the project list.");
        assert.equal(await header.evaluate((element) => getComputedStyle(element).position), "fixed");
        const titleSpacing = await header.evaluate(async (element) => {
            const root = document.documentElement;
            const projects = element.parentElement.querySelector(".mobile-projects");
            const afterLayout = () => new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const read = () => ({
                top: element.getBoundingClientRect().top,
                clearance: projects.getBoundingClientRect().top - element.getBoundingClientRect().bottom,
                gap: element.querySelector("h2").getBoundingClientRect().top -
                    element.querySelector("button").getBoundingClientRect().bottom,
            });
            const normal = read();
            root.style.setProperty("--mobile-safe-top", "48px");
            await afterLayout();
            const inset = read();
            root.style.removeProperty("--mobile-safe-top");
            await afterLayout();
            return { normal, inset };
        });
        const { normal, inset } = titleSpacing;
        assert.equal(normal.top, 24);
        assert.equal(inset.top, 48);
        assert.equal(inset.gap, normal.gap + 48);
        assert([normal, inset].every(({ clearance }) => Math.abs(clearance - 6) < 1),
            "Reserve room for the fixed title, including its safe-area spacing.");

        const viewportChange = await belt.evaluate((timeline) => {
            const root = document.documentElement;
            const header = timeline.parentElement.querySelector(".title");
            const read = () => ({ headerTop: header.getBoundingClientRect().top,
                beltBottom: timeline.getBoundingClientRect().bottom,
                pageHeight: timeline.parentElement.getBoundingClientRect().height });
            const before = read();
            root.style.setProperty("--mobile-height", "calc(100dvh - 100px)");
            const after = read();
            root.style.removeProperty("--mobile-height");
            return { before, after, viewportBottom: innerHeight,
                bottomGap: parseFloat(getComputedStyle(timeline).bottom) };
        });
        assert.deepEqual(viewportChange.after, viewportChange.before,
            "A change in dynamic viewport height must not shift the title or timeline.");
        assert(Math.abs(viewportChange.viewportBottom - viewportChange.before.beltBottom - viewportChange.bottomGap) < 1);
        const landscapeCard = groups.getByRole("button", { name: "Open project: WebGPU 3D GIS Dashboard", exact: true });
        const portraitCard = groups.getByRole("button", { name: "Open project: Par Seeker", exact: true });
        const subtitle = portraitCard.locator(".mobile-project-subtitle");
        assert.equal(await subtitle.textContent(), "FastAPI · MongoDB · Stripe Connect");
        assert.equal(await portraitCard.getAttribute("aria-describedby"), await subtitle.getAttribute("id"));
        assert.equal(await landscapeCard.locator(".mobile-project-subtitle").count(), 0);
        const [landscape, portrait] = await Promise.all([landscapeCard, portraitCard].map(async (card) => {
            const thumbnail = card.locator(".mobile-project-image");
            await card.locator('.mobile-project-image[style*="--mobile-thumbnail-fill"]').waitFor();
            return thumbnail.evaluate((tile) => {
                const image = tile.querySelector("img");
                const style = getComputedStyle(tile.firstElementChild);
                const { width, height } = tile.getBoundingClientRect();
                return {
                    width,
                    height,
                    portrait: image.naturalHeight > image.naturalWidth,
                    objectFit: getComputedStyle(image).objectFit,
                    filter: getComputedStyle(image).filter,
                    mask: style.maskImage,
                    maskSize: style.maskSize.split(" ").map(Number.parseFloat),
                    animation: style.animationName,
                    maskPosition: style.maskPosition,
                    fill: tile.style.getPropertyValue("--mobile-thumbnail-fill"),
                    background: style.backgroundImage,
                };
            });
        }));
        assert.equal(landscape.width, portrait.width, "All thumbnail slots share a width.");
        const originalDiameter = Math.min(112, Math.max(80, phone.viewport.width * 0.28));
        assert(Math.abs(landscape.width - originalDiameter * 0.9) < 1, "The thumbnail slot is 90% of the original diameter.");
        assert.equal(landscape.portrait, false);
        assert.equal(portrait.portrait, true);
        for (const tile of [landscape, portrait]) {
            assert.equal(tile.width, tile.height);
            const [maskWidth, maskHeight] = tile.maskSize;
            assert.equal(maskWidth, maskHeight, "The thumbnail mask is circular.");
            assert(maskWidth >= tile.width * 0.8 - 0.01 && maskWidth <= tile.width + 0.01,
                "Each mask's base diameter must be 80–100% of its thumbnail slot.");
            assert.equal(tile.objectFit, "contain");
            assert.equal(tile.filter, "none", "The center image must stay sharp.");
            assert.match(tile.mask, /^radial-gradient/);
            assert.match(tile.background, /^linear-gradient/);
            assert.equal(tile.animation, "none", "The mask stays centered under reduced motion.");
            assert.equal(tile.maskPosition, "50% 50%");
        }
        assert.match(landscape.fill, /^linear-gradient\(to bottom/);
        assert.match(portrait.fill, /^linear-gradient\(to right/);
        assert.notEqual(landscape.fill.replace("to bottom", ""), portrait.fill.replace("to right", ""));
        const cardHeights = await groups.locator(".mobile-project-button").evaluateAll((cards) =>
            cards.map((card) => card.getBoundingClientRect().height));
        assert.equal(new Set(cardHeights).size, 1, "Portrait, landscape and missing thumbnails use the same row height.");

        await page.emulateMedia({ reducedMotion: "no-preference" });
        const maskSelector = ".mobile-project-image.is-drifting > .mobile-project-image-viewport";
        const landscapeMask = landscapeCard.locator(maskSelector);
        const portraitMask = portraitCard.locator(maskSelector);
        const trajectories = await Promise.all([landscapeMask, portraitMask].map((mask) => mask.evaluate((element) => {
            const { animationDuration, animationDelay, animationPlayState } = getComputedStyle(element);
            return { animationDuration, animationDelay, animationPlayState };
        })));
        assert(trajectories.every(({ animationPlayState }) => animationPlayState === "running"));
        assert.notDeepEqual(trajectories[0], trajectories[1], "Each mask has independent timing.");
        const fixedImage = landscapeMask.locator("img");
        const imageBeforeDrift = await fixedImage.boundingBox();
        const movingMask = await landscapeMask.elementHandle();
        const initialMask = await movingMask.evaluate((element) => {
            const { maskPosition, maskSize } = getComputedStyle(element);
            return { maskPosition, maskSize };
        });
        const nextMaskPosition = await page.waitForFunction(({ mask, start }) => {
            const { maskPosition, maskSize } = getComputedStyle(mask);
            return maskPosition !== start.maskPosition && maskSize !== start.maskSize && maskPosition;
        }, { mask: movingMask, start: initialMask });
        const offsets = (await nextMaskPosition.jsonValue()).matchAll(/([\d.]+)px/g);
        assert(Math.hypot(...Array.from(offsets, ([, offset]) => Number(offset))) <= 6.01);
        const diameters = await landscapeMask.evaluate((element) => {
            const animation = element.getAnimations()[0];
            const { duration, delay } = animation.effect.getTiming();
            animation.pause();
            return [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875].map((progress) => {
                animation.currentTime = delay + duration * (1 + progress);
                return getComputedStyle(element).maskSize.split(" ").map(Number.parseFloat);
            });
        });
        assert(diameters.every(([width, height]) => Math.abs(width - height) < 0.001));
        const factors = diameters.map(([width]) => width / landscape.maskSize[0]);
        assert(Math.abs(Math.min(...factors) - 0.9) < 0.001 && Math.abs(Math.max(...factors) - 1) < 0.001,
            "The animated mask must stay between 90% and 100% of its base diameter.");
        assert.deepEqual(await fixedImage.boundingBox(), imageBeforeDrift, "Only the mask should move.");
        assert.deepEqual(await groups.locator(".mobile-project-button").evaluateAll((cards) =>
            cards.map((card) => card.getBoundingClientRect().height)), cardHeights);
        await page.emulateMedia({ reducedMotion: "reduce" });

        await page.setViewportSize({ width: phone.viewport.width, height: 720 });
        const projectLayout = () => groups.evaluate((element) => {
            const scroller = document.scrollingElement;
            return {
                top: element.getBoundingClientRect().top + scroller.scrollTop,
                scrollRange: scroller.scrollHeight - scroller.clientHeight,
            };
        });
        const expandedLayout = await projectLayout();
        const expandedHeader = await header.boundingBox();
        assert(expandedLayout.scrollRange >= 14, "The four-card list should scroll at this height.");
        const upper = { x: phone.viewport.width / 2, y: 190 };
        const lower = { x: upper.x, y: 365 };
        await touchSwipe(page, lower, upper);
        const compactYearTitle = header.getByText(`Jack's ${endYear} Projects`, { exact: true });
        await compactYearTitle.waitFor();
        assert.deepEqual(await header.boundingBox(), expandedHeader, "The fixed title must hold its position during a swipe.");
        assert.deepEqual(await projectLayout(), expandedLayout, "Compacting the header must preserve the list's position and scroll range.");
        await touchSwipe(page, upper, lower);
        await header.getByText("Jack's Gallery", { exact: true }).waitFor();
        assert.deepEqual(await projectLayout(), expandedLayout, "Expanding the header must preserve the list's position and scroll range.");
        assert.equal(await allYears.getAttribute("aria-pressed"), "false");
        await waitForMobileYear(page, endYear);
        await page.setViewportSize(phone.viewport);

        await allYears.click();
        assert.equal(await allYears.getAttribute("aria-pressed"), "true");
        for (const [card, layout] of [[landscapeCard, landscape], [portraitCard, portrait]]) {
            assert.deepEqual(await card.locator(".mobile-project-image-viewport").evaluate((element) =>
                getComputedStyle(element).maskSize.split(" ").map(Number.parseFloat)), layout.maskSize,
                "Switching to All years must reuse each project's base diameter.");
        }
        const allYearsGlow = () => allYears.evaluate((button) => getComputedStyle(button).animationName);
        assert.equal(await allYearsGlow(), "none", "Reduce Motion must keep the selected glow static.");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        assert.equal(await allYearsGlow(), "mobile-year-glow");
        await page.getByRole("region", { name: "Jack's all projects", exact: true }).waitFor();
        assert(await header.locator("h2").isHidden(), "All years must only show the gallery title row.");
        const yearGroups = await page.locator(".mobile-project-group").evaluateAll((groups) => groups.map((group) => ({
            year: Number(group.querySelector("h3").textContent),
            projectYears: [...group.querySelectorAll(".mobile-project-list > li")].map((project) => Number(project.dataset.year)),
        })));
        const fixtureYears = Array.from(new Set(projects.map((project) => project.year))).sort((a, b) => b - a);
        assert.deepEqual(yearGroups.map(({ year }) => year), fixtureYears);
        for (const { year, projectYears } of yearGroups) {
            assert.deepEqual(projectYears, projects.filter((project) => project.year === year).map((project) => project.year));
        }

        const headerBeforeScroll = await header.boundingBox();
        const beltBeforeScroll = await belt.boundingBox();
        const listBounds = await groups.boundingBox();
        assert(phone.viewport.height - beltBeforeScroll.y - beltBeforeScroll.height < 24, "The timeline belongs at the bottom of the phone.");
        const listX = listBounds.x + listBounds.width / 2;
        const visibleHeight = beltBeforeScroll.y - listBounds.y;
        const beltElement = await belt.elementHandle();
        // Changing orientation and switching to All years can scroll the page.
        // Let that fade finish before testing the next swipe.
        await page.waitForFunction((element) => !element.classList.contains("is-gallery-scrolling") &&
            getComputedStyle(element).opacity === "1", beltElement, { timeout: 2000 });
        assert.equal(await beltElement.evaluate((element) => getComputedStyle(element).transitionProperty), "opacity");
        await touchSwipe(page,
            { x: listX, y: listBounds.y + visibleHeight * 0.8 },
            { x: listX, y: listBounds.y + visibleHeight * 0.3 }, {
                whileHeld: () => page.waitForFunction((element) => Number(getComputedStyle(element).opacity) < 1, beltElement),
            });
        await page.waitForFunction(() => document.scrollingElement.scrollTop > 0);
        await page.waitForFunction((element) => getComputedStyle(element).opacity === "1", beltElement);
        const compactTitle = page.locator(".mainFrame > .title.is-compact");
        await compactTitle.waitFor();
        const compactHeader = await header.boundingBox();
        assert.deepEqual(compactHeader, headerBeforeScroll, "Scrolling All years must keep the title in place.");
        assert.equal(await title.textContent(), "Jack's all projects");
        assert.equal(await header.evaluate((element) => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
        assert(await header.evaluate((element) => {
            const buttonBottom = element.querySelector("button").getBoundingClientRect().bottom;
            const { left, width } = element.getBoundingClientRect();
            const hit = document.elementFromPoint(left + width / 2, buttonBottom + 12);
            return !element.contains(hit);
        }), "The transparent title must leave the list interactive below the compact controls.");
        assert.deepEqual(await belt.boundingBox(), beltBeforeScroll);
        assert.equal(await groups.evaluate((list) => list.scrollTop), 0, "The project list should use the page scroller.");
        await page.evaluate(async () => {
            document.scrollingElement.scrollTop -= 64;
            await new Promise(requestAnimationFrame);
        });
        assert(await page.evaluate(() => document.scrollingElement.scrollTop > 0));
        assert(await compactTitle.isVisible(), "Reversing mid-list should keep the all-years header compact.");
        await page.evaluate(async () => {
            document.scrollingElement.scrollTop = 8;
            await new Promise(requestAnimationFrame);
        });
        await groups.dispatchEvent("wheel", { deltaY: -1, bubbles: true });
        assert(await compactTitle.isVisible(), "The all-years header should stay compact just short of the top.");
        await page.evaluate(() => { document.scrollingElement.scrollTop = 0; });
        await compactTitle.waitFor({ state: "detached" });
        assert(await header.locator("h2").isHidden());

        const mobileView = page.waitForResponse((response) =>
            new URL(response.url()).pathname === "/ws/analytics/events" &&
            response.request().postDataJSON()?.type === "project");
        const earlyProject = mobileSampleProject(page, startYear);
        await earlyProject.scrollIntoViewIfNeeded();
        const previewScroll = await page.evaluate(() => document.scrollingElement.scrollTop);
        await earlyProject.click();
        const recorded = await mobileView;
        assert.equal(recorded.status(), 204);
        assert.deepEqual(recorded.request().postDataJSON(), {
            type: "project", year: startYear, name: `Sample project ${startYear}`, source: "hrjlhy.com",
        });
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
        assert.equal(await modal.evaluate((element) => getComputedStyle(element, "::backdrop").display), "none");
        assert.deepEqual(await readPageBackground(), pageBackground, "The project preview must keep the page background at both viewport edges.");
        assert(geometry.width >= geometry.viewportWidth * 0.88);
        assert(geometry.height >= geometry.viewportHeight * 0.84);
        assert(Math.abs(geometry.top + geometry.height / 2 - geometry.viewportHeight / 2) < 24);
        assert(Math.abs(geometry.left + geometry.width / 2 - geometry.viewportWidth / 2) < 4);
        assert(geometry.closeTop - geometry.top < 54 && geometry.right - geometry.closeRight < 24);
        await modal.locator(".mobile-preview-close").click();
        await page.locator("html.is-mobile-preview-open").waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), previewScroll);
        assert.equal(await allYears.getAttribute("aria-pressed"), "true");
        await allYears.click();
        assert.equal(await allYears.getAttribute("aria-pressed"), "false");
        assert.equal(await allYearsGlow(), "none");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await waitForMobileYear(page, initialMobileYear);
        assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
        await mobileSampleProject(page, initialMobileYear).click();
        await modal.waitFor();
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
        await waitForMobileYear(page, initialMobileYear);
        if (endYear - startYear >= 3) {
            await page.setViewportSize({ width: 320, height: 568 });
            await page.evaluate(() => { document.scrollingElement.scrollTop = 100; });
            await compactTitle.waitFor();
            const shortYear = endYear - 1;
            await fallback.getByRole("button", { name: `Show projects from ${shortYear}`, exact: true }).click();
            await header.getByText(`Jack's ${shortYear} Projects`, { exact: true }).waitFor();
            await waitForMobileYear(page, shortYear);
            const shortLayout = await projectLayout();
            assert.equal(shortLayout.scrollRange, 0);
            await touchSwipe(page, { x: 160, y: 180 }, { x: 160, y: 280 });
            await header.getByText("Jack's Gallery", { exact: true }).waitFor();
            assert.deepEqual(await projectLayout(), shortLayout, "Pulling down on a short list should expand the header in place.");
            await page.setViewportSize(phone.viewport);
            await page.emulateMedia({ reducedMotion: "no-preference" });
            await fallback.getByRole("button", { name: `Show projects from ${endYear}`, exact: true }).click();
            await waitForMobileYear(page, endYear);
            assert.equal(await fallback.locator('button[aria-pressed="true"]').evaluate((button) =>
                getComputedStyle(button).animationName), "mobile-year-glow");
            await swipeTimeline(page, belt, { fast: true });
            await waitForMobileYear(page, startYear + 2);
            await page.waitForFunction(() => document.querySelector("div.timelineBelt").style.getPropertyValue("--mobile-belt-drag") === "");
        }
        await page.setViewportSize({ width: 320, height: 568 });
        assert(await groups.evaluate((list) => list.clientHeight > 100));
        assert(await belt.evaluate((element) => element.getBoundingClientRect().bottom <= innerHeight));
        await allYears.click();
        await page.evaluate(() => { document.scrollingElement.scrollTop = 100; });
        await compactTitle.waitFor();
        const nextYear = endYear - startYear >= 3 ? startYear + 1 : initialMobileYear;
        await fallback.getByRole("button", { name: `Show projects from ${nextYear}`, exact: true }).click();
        await compactTitle.waitFor({ state: "detached" });
        assert.equal(await title.textContent(), "Jack's Gallery");
        await waitForMobileYear(page, nextYear);
        await title.evaluate(async (element) => {
            await Promise.all(element.getAnimations().map((animation) => animation.finished));
        });
        assert(await title.evaluate((element) => element.scrollWidth <= element.clientWidth),
            "The expanded gallery title must fit alongside All years on a 320px screen.");
        assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
        await allYears.click();
        assert.equal(await title.textContent(), "Jack's all projects");
        assert.deepEqual(errors, []);
        console.log("The mobile gallery keeps its fixed title in place as it compacts and scrolls the project list.");
    } finally {
        await page.close();
    }
}

async function verifyMobilePreviewOrientation(browser, origin) {
    const touchPreview = new URL("/fixture-touch-preview", origin);
    touchPreview.hostname = "localhost";
    const touchProjects = projects.filter(({ name }) => name === `Sample project ${initialMobileYear}` || name === longProjectName);
    const originalUrls = touchProjects.map((project) => project.URLs);
    for (const project of touchProjects) project.URLs = [touchPreview.href];
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", phone);
    const cdp = await page.context().newCDPSession(page);
    try {
        await page.route(touchPreview.href, (route) => route.fulfill({
            contentType: "text/html",
            body: `<!doctype html>
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <style>body { min-width: 1600px; min-height: 1800px; }</style>
                <h1>Sample project preview</h1>
                <button type="button" onclick="this.textContent='Preview tapped'">Preview action</button>
                <script>
                    window.addEventListener("touchstart", () => { document.body.dataset.touched = "yes"; }, { passive: true });
                </script>`,
        }));
        const modal = page.locator(".mobile-project-dialog");
        const iframe = modal.locator(".mobile-preview-frame");
        const frame = iframe.contentFrame();
        const previewBody = frame.locator("body");
        const close = modal.getByRole("button", { name: "Close project preview" });
        const rotation = (value) => page.locator(`html[data-portrait-rotation="${value}"]`);
        const checkFrame = async (layout) => {
            await frame.getByRole("heading", { name: "Sample project preview" }).waitFor();
            assert.equal(await modal.getAttribute("data-preview-layout"), layout);
            assert(await previewBody.evaluate((_, direction) => matchMedia(`(orientation: ${direction})`).matches, layout));
            const geometry = await iframe.evaluate((element) => {
                const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
                const area = element.parentElement;
                return {
                    angle: Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI),
                    scale: Math.hypot(matrix.a, matrix.b),
                    width: element.clientWidth, height: element.clientHeight,
                    areaWidth: area.clientWidth, areaHeight: area.clientHeight,
                };
            });
            const landscape = layout === "landscape";
            assert.equal(geometry.angle, landscape ? 90 : 0);
            assert(Math.abs(geometry.scale - mobilePreviewScale) < 0.001);
            assert(Math.abs(geometry.width * geometry.scale - (landscape ? geometry.areaHeight : geometry.areaWidth)) <= 1);
            assert(Math.abs(geometry.height * geometry.scale - (landscape ? geometry.areaWidth : geometry.areaHeight)) <= 1);
        };
        const checkPreviewTouch = async (landscape) => {
            assert.equal(await previewBody.evaluate(() => location.origin), touchPreview.origin);
            const bounds = await iframe.boundingBox();
            const width = (landscape ? bounds.height : bounds.width) / mobilePreviewScale;
            const height = (landscape ? bounds.width : bounds.height) / mobilePreviewScale;
            const screenPoint = (x, y) => landscape
                ? { x: bounds.x + bounds.width - y * mobilePreviewScale, y: bounds.y + x * mobilePreviewScale }
                : { x: bounds.x + x * mobilePreviewScale, y: bounds.y + y * mobilePreviewScale };
            const localButton = await frame.getByRole("button", { name: "Preview action" }).evaluate((element) => {
                const { x, y, width, height } = element.getBoundingClientRect();
                return { x: x + width / 2, y: y + height / 2 };
            });
            const tap = screenPoint(localButton.x, localButton.y);
            await page.touchscreen.tap(tap.x, tap.y);
            await frame.getByRole("button", { name: "Preview tapped" }).waitFor();
            assert.equal(await previewBody.getAttribute("data-touched"), "yes");

            const iframeNode = await iframe.elementHandle();
            const child = await iframeNode.contentFrame();
            await touchSwipe(page, screenPoint(width * 0.6, height * 0.8), screenPoint(width * 0.6, height * 0.3));
            await child.waitForFunction(() => scrollY > 30, undefined, { timeout: 5000 });
            if (landscape) {
                await touchSwipe(page, screenPoint(width * 0.8, height * 0.55), screenPoint(width * 0.3, height * 0.55));
                await child.waitForFunction(() => scrollX > 30, undefined, { timeout: 5000 });
            }

            // A swipe at the embedded document's edge must stay out of the gallery.
            const galleryPosition = () => page.evaluate(() => {
                const groups = document.querySelector(".mobile-project-groups");
                return [scrollY, groups.scrollTop, groups.getBoundingClientRect().top];
            });
            const before = await galleryPosition();
            await child.evaluate(() => scrollTo(document.documentElement.scrollWidth, document.documentElement.scrollHeight));
            await child.waitForFunction(() =>
                scrollY >= document.scrollingElement.scrollHeight - innerHeight - 1 &&
                scrollX >= document.scrollingElement.scrollWidth - innerWidth - 1);
            const x = bounds.x + bounds.width / 2;
            await touchSwipe(page, { x, y: bounds.y + bounds.height * 0.8 }, { x, y: bounds.y + bounds.height * 0.3 });
            assert.deepEqual(await galleryPosition(), before);
        };

        await page.getByRole("button", { name: "All years", exact: true }).tap();
        await page.evaluate(() => scrollTo(0, 48));
        await page.locator(".mainFrame > .title.is-compact").waitFor();
        const galleryTop = await page.locator(".mobile-project-groups").evaluate((groups) => groups.getBoundingClientRect().top);
        await mobileSampleProject(page, initialMobileYear).tap();
        await checkFrame("landscape");
        assert.equal(await page.locator(".mobile-project-groups").evaluate((groups) => groups.getBoundingClientRect().top), galleryTop);
        assert.equal(await page.evaluate(() => document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight), 0);
        await checkPreviewTouch(true);
        await previewBody.evaluate((body) => { body.dataset.preserved = "yes"; });
        for (const [type, angle, value] of [["landscapePrimary", 90, 90], ["landscapeSecondary", 270, -90]]) {
            await rotatePhone(cdp, type, angle);
            await rotation(value).waitFor({ state: "attached" });
            assert(await page.evaluate(() => document.body.clientWidth < document.body.clientHeight));
            assert(await modal.evaluate((element) => element.clientWidth < element.clientHeight));
            await checkFrame("landscape");
            assert.equal(await previewBody.getAttribute("data-preserved"), "yes", "Turning the phone must not reload the iframe.");
        }

        await close.click();
        await page.locator("html.is-mobile-preview-open").waitFor({ state: "detached" });
        const groups = page.locator(".mobile-project-groups");
        assert.equal(await groups.evaluate((element) => element.scrollTop), 48);
        const mobileProject = page.getByRole("button", { name: `Open project: ${longProjectTitle}`, exact: true });
        await mobileProject.scrollIntoViewIfNeeded();
        const previewScroll = await groups.evaluate((element) => element.scrollTop);
        await mobileProject.tap();
        await checkFrame("portrait");
        await rotatePhone(cdp, "portraitPrimary", 0);
        await page.locator("html[data-portrait-rotation]").waitFor({ state: "detached" });
        await checkFrame("portrait");
        await checkPreviewTouch(false);
        await close.click();
        await page.locator("html.is-mobile-preview-open").waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => scrollY), previewScroll);

        await rotatePhone(cdp, "landscapePrimary", 90);
        await rotation(90).waitFor({ state: "attached" });
        if (startYear !== endYear) {
            const belt = page.locator("div.timelineBelt");
            await belt.scrollIntoViewIfNeeded();
            await swipeTimeline(page, belt, { rotation: 90 });
            await waitForMobileYear(page, startYear);
        }
        const phoneThumbnail = page.getByRole("button", { name: `Open project: ${phoneProject}`, exact: true }).locator("img");
        await phoneThumbnail.scrollIntoViewIfNeeded();
        assert(await phoneThumbnail.evaluate(async (image) => {
            await image.decode();
            const { clientWidth, clientHeight } = image.parentElement;
            return clientWidth === clientHeight && image.naturalHeight > image.naturalWidth &&
                getComputedStyle(image).objectFit === "contain";
        }));
        const docButton = page.getByRole("button", { name: `Open project: ${documentName}`, exact: true });
        await docButton.tap();
        await modal.waitFor();
        assert.equal(await iframe.getAttribute("src"), origin + documentPreviewPath);
        await checkFrame("portrait");
        await close.tap();
        assert.deepEqual(errors, []);
        console.log("Scaled cross-origin mobile previews fill the window and accept taps and scrolling in both layouts.");
    } finally {
        touchProjects.forEach((project, index) => { project.URLs = originalUrls[index]; });
        await page.close();
    }
}

async function verifyMobileGpuTimeline(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?modern", phone);
    try {
        await waitForMobileYear(page, initialMobileYear);
        const belt = page.locator("div.timelineBelt.is-mobile-model-ready");
        await belt.waitFor({ timeout: 15000 });
        const downloads = await page.evaluate(() => performance.getEntriesByType("resource").map(entry => entry.name));
        assert(downloads.some(url => url.endsWith(".dae.gz")), "Use the compressed timeline model in production.");
        assert(!downloads.some(url => /\.(?:dae|mp4)$/.test(url)), "Skip the original model and hidden video on mobile.");
        const allYears = page.getByRole("button", { name: "All years", exact: true });
        const buttonBounds = await allYears.boundingBox();
        const titleBounds = await page.locator(".mainFrame > .title > p.title").boundingBox();
        assert(buttonBounds && titleBounds && buttonBounds.x >= titleBounds.x + titleBounds.width);
        assert(Math.abs(buttonBounds.y + buttonBounds.height / 2 - titleBounds.y - titleBounds.height / 2) < 4);
        const canvas = belt.locator("canvas.timelineBelt");
        assert(await canvas.isVisible());
        const lightBeltFilter = await canvas.evaluate((element) => getComputedStyle(element).filter);
        await page.emulateMedia({ colorScheme: "dark" });
        await page.locator('html[data-gallery-theme="dark"]').waitFor({ state: "attached" });
        assert.equal(await canvas.evaluate((element) => getComputedStyle(element).filter), lightBeltFilter);
        await page.emulateMedia({ colorScheme: "light" });
        assert.equal(await belt.locator(".mobile-year-fallback").isVisible(), false);
        const labels = belt.locator(".timeList.is-ready > li[data-year]");
        await labels.first().waitFor({ state: "attached" });
        assert.equal(await labels.count(), 9, "Mobile WebGPU must reuse the nine physical board positions.");
        const recent = [Math.max(startYear, endYear - 1), endYear, startYear];
        const boards = await labels.evaluateAll((items, years) => items
            .filter((item) => years.includes(Number(item.dataset.year)) && Number(item.style.opacity) > 0.5)
            .map((item) => {
                const rect = item.getBoundingClientRect();
                const lines = [...item.querySelectorAll(".mobile-year-digits > span")].map((line) => {
                    const bounds = line.getBoundingClientRect();
                    return { text: line.textContent, x: bounds.x + bounds.width / 2, y: bounds.y,
                        fontSize: parseFloat(getComputedStyle(line).fontSize) };
                });
                return {
                    year: Number(item.dataset.year), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
                    width: rect.width, height: rect.height, lines,
                };
            }).sort((a, b) => a.x - b.x), recent);
        assert.deepEqual(boards.map(({ year }) => year), recent, "The front-facing boards run left to right by year.");
        const selectedPlate = belt.locator('.timeList > li[aria-pressed="true"]');
        assert.equal(await selectedPlate.getAttribute("data-year"), String(endYear));
        const selectedDigits = selectedPlate.locator(".mobile-year-digits");
        const readSelectedInk = () => selectedDigits.locator("span").first().evaluate((element) => {
            const { backgroundClip, backgroundImage, filter } = getComputedStyle(element);
            return { backgroundClip, backgroundImage, filter };
        });
        const latestInk = await readSelectedInk();
        assert.equal(latestInk.backgroundClip, "text");
        assert.match(latestInk.backgroundImage, /^linear-gradient/);
        assert.match(latestInk.filter, /^drop-shadow/);
        const unselectedDigits = belt.locator('.timeList > li[aria-pressed="false"] .mobile-year-digits > span').first();
        assert.equal(await unselectedDigits.evaluate((element) => getComputedStyle(element).backgroundImage), "none");
        const timelineGlow = belt.locator(".mobile-timeline-glow");
        const glowOutline = timelineGlow.locator("path");
        const readGlowAnimation = () => timelineGlow.evaluate((element) => getComputedStyle(element).animationName);
        assert.match(await glowOutline.getAttribute("d") ?? "", /^M[^M]+L[^M]+Z$/,
            "The glow must follow a closed outline projected from the rendered plate.");
        assert(await glowOutline.evaluate((path) => {
            const { x, y, width, height } = path.getBBox();
            const viewport = path.ownerSVGElement.viewBox.baseVal;
            return x > 0 && y > 0 && width > 0 && height > width && height > viewport.height * 0.86 &&
                x + width < viewport.width && y + height < viewport.height;
        }), "The upright plate must fill the shorter timeline without clipping.");
        assert.equal(await selectedDigits.evaluate((element) => getComputedStyle(element).boxShadow), "none");
        assert.equal(await readGlowAnimation(), "none");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        assert.equal(await readGlowAnimation(), "mobile-timeline-glow");
        await page.emulateMedia({ reducedMotion: "reduce" });
        for (const { year, width, height, lines } of boards) {
            assert(height > width, "The faces remain upright when the belt runs horizontally.");
            const digits = String(year).padStart(4, "0");
            assert.deepEqual(lines.map(({ text }) => text), [digits.slice(0, 2), digits.slice(2)]);
            assert(lines.every(({ fontSize }) => fontSize > 28), "The larger mobile digits must apply to the WebGPU boards.");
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
            assert.equal(await glowOutline.getAttribute("d"), null);
            await swipeTimeline(page, belt, {
                whileHeld: async () => {
                    await waitForMobileYear(page, startYear);
                    assert.equal(await belt.locator('.timeList > li[aria-pressed="true"]').getAttribute("data-year"), String(startYear));
                    const earlierInk = await readSelectedInk();
                    assert.match(earlierInk.backgroundImage, /^linear-gradient/);
                    assert.notEqual(earlierInk.backgroundImage, latestInk.backgroundImage);
                },
            });
            await page.waitForFunction((before) => [...document.querySelectorAll(".timeList.is-ready > li")]
                .some((item, index) => item.style.transform !== before[index]), previousTransforms);
            await waitForMobileYear(page, startYear);
            assert.equal(await allYears.getAttribute("aria-pressed"), "false");
            if (endYear - startYear >= 3) {
                await page.emulateMedia({ reducedMotion: "no-preference" });
                await swipeTimeline(page, belt, { fast: true });
                await waitForMobileYear(page, startYear + 3);
            }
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

async function setPageHidden(page, hidden) {
    await page.evaluate(value => {
        Object.defineProperty(document, "hidden", { configurable: true, value });
        Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
}

async function verifyPreviewPlayback(browser, origin) {
    const year = projects.filter(project => project.year === endYear);
    const [first, second] = year;
    const original = [first.URLs, second.URLs];
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU");
    try {
        first.URLs = ["/fixture-preview?a", "/fixture-preview?b"];
        second.URLs = ["/fixture-preview?c", "/fixture-preview?d"];
        const start = Date.parse("2026-06-15T12:00:00Z");
        await page.clock.install({ time: new Date(start) });
        const params = new URLSearchParams({ noWebGPU: "", project: second.name, year: endYear });
        await page.goto(`${origin}/?${params}`, { waitUntil: "domcontentloaded" });
        const frames = page.locator(".iframes iframe");
        const indices = () => frames.evaluateAll(items => items.map(item => item.dataset.urlIndex ?? "-"));
        await page.locator(".iframe-wrapper.is-dashboard-pinned iframe.show").waitFor();
        await page.waitForFunction(n => document.querySelectorAll(".iframes iframe.show").length === n, year.length);
        await page.clock.pauseAt(new Date(start + 30_000));
        const before = await indices();
        await page.clock.fastForward(5000);
        const rotated = await indices();
        assert.equal(before.filter(index => index !== "-").length, 2);
        assert.equal(before.filter((index, i) => rotated[i] !== index).length, 1);
        const pinned = page.locator(".iframe-wrapper.is-dashboard-pinned");
        const pinnedIndex = Number(await pinned.getAttribute("data-index"));
        assert.notEqual(rotated[pinnedIndex], before[pinnedIndex], "Only the pinned frame rotates.");

        await setPageHidden(page, true);
        await page.clock.fastForward(25_000);
        assert.deepEqual(await indices(), rotated, "A hidden open preview stays loaded and paused.");
        await setPageHidden(page, false);
        await page.clock.fastForward(5000);
        assert.deepEqual(await indices(), before);

        const close = async () => {
            await page.keyboard.press("Escape");
            await page.clock.runFor(850);
            assert.equal(await page.locator(".iframe-wrapper.active").count(), 0);
        };
        const open = async () => {
            await page.locator(".iframe-wrapper").first().press("Enter");
            await page.clock.runFor(4000);
            assert.equal(await page.locator(".iframes iframe.show").count(), year.length);
        };
        await close();
        await page.clock.fastForward(10_000);
        assert.deepEqual(await indices(), before, "Closed previews stop rotating immediately.");
        await open();
        await page.clock.fastForward(6000);
        assert.equal(await page.locator('.iframes iframe[src="about:blank"]').count(), 0,
            "Quick reopens cancel pending unloads.");
        await close();
        await page.clock.fastForward(16_000);
        assert.equal(await page.locator('.iframes iframe[src="about:blank"]').count(), year.length);
        assert((await indices()).every(value => value === "-"));
        await open();
        assert.equal((await indices()).filter(index => index !== "-").length, 2);
        assert.deepEqual(errors, []);
        console.log("Only the current preview rotates. Closed cards release their frames after the grace period.");
    } finally {
        [first.URLs, second.URLs] = original;
        await page.close();
    }
}

async function verifySharedProject(browser, origin, { mobile = false } = {}) {
    const sharedYear = mobile ? startYear : endYear;
    const sharedName = `Sample project ${sharedYear}`;
    const before = analyticsEvents.length;
    const params = new URLSearchParams({ noGraphics: "1", project: sharedName, utm_source: "resume" });
    if (!mobile) params.set("year", String(sharedYear));
    const { page, errors } = await openPage(browser, origin, `/?${params}`, mobile ? phone : undefined);
    try {
        const frame = mobile ? "dialog.mobile-project-dialog[open] iframe" : ".iframe-wrapper.is-dashboard-pinned iframe";
        await page.locator(frame).waitFor({ state: "attached" });
        assert.equal(new URL(page.url()).origin, origin);
        assert.equal(new URL(page.url()).searchParams.get("project"), sharedName);
        const preview = page.frameLocator(frame);
        await preview.getByRole("heading", { name: "Sample project preview" }).waitFor({ state: "attached" });
        const external = page.locator(mobile ? ".mobile-preview-external" : ".summary-title-link");
        await external.waitFor();
        const previewLink = page.locator(".preview-project-link");
        if (mobile) {
            assert(await previewLink.isHidden());
        } else {
            await previewLink.waitFor();
            assert.equal((await previewLink.textContent()).trim(), sharedName);
            assert.equal(await previewLink.getAttribute("href"), await external.getAttribute("href"));
        }
        assert.equal(new URL(await external.getAttribute("href"), origin).searchParams.get("utm_source"), "hrjlhy.com");
        assert.equal(new URL(await page.locator(frame).getAttribute("src"), origin).searchParams.has("utm_source"), false);
        await page.waitForLoadState("networkidle");
        assert.deepEqual(analyticsEvents.slice(before).filter(({ type }) => type === "project"),
            [{ type: "project", name: sharedName, year: sharedYear, source: "resume" }]);
        if (mobile) {
            const dialog = page.getByRole("dialog", { name: sharedName });
            await dialog.getByRole("button", { name: "Close project preview" }).tap();
            await dialog.waitFor({ state: "hidden" });
            await waitForMobileYear(page, sharedYear);
            const repeatView = page.waitForResponse((response) => {
                if (new URL(response.url()).pathname !== "/ws/analytics/events") return false;
                const event = response.request().postDataJSON();
                return event?.type === "project" && event.name === sharedName && event.source === "hrjlhy.com";
            });
            await mobileSampleProject(page, sharedYear).tap();
            assert.equal((await repeatView).status(), 204, "Reopens in the same tab must reach the server for interval deduplication.");
        } else {
            const desktopFrame = page.locator(frame);
            const geometry = await desktopFrame.evaluate((element) => {
                const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
                const card = element.closest(".iframe-wrapper");
                const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(card);
                return {
                    scale: matrix.a,
                    width: element.clientWidth * matrix.a,
                    height: element.clientHeight * matrix.d,
                    cardWidth: card.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
                    cardHeight: card.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom),
                };
            });
            assert(Math.abs(geometry.scale - 0.5 * desktopPreviewScale) < 0.001);
            assert(Math.abs(geometry.width - geometry.cardWidth) <= 1 && Math.abs(geometry.height - geometry.cardHeight) <= 1);
            await page.emulateMedia({ colorScheme: "dark" });
            await page.locator('html[data-gallery-theme="dark"]').waitFor({ state: "attached" });
            await verifyArchitectureLens(page);
            await page.getByRole("button", { name: "Dark mode", exact: true }).click();
            await page.locator('html[data-gallery-theme="light"]').waitFor({ state: "attached" });
            assert(await page.locator(frame).isVisible(), "Changing the theme must keep the current project open.");
        }
        assert.deepEqual(errors, []);
        console.log(mobile
            ? "Project-only mobile share link restores its preview."
            : "Full share link restores its preview without WebGPU.");
    } finally {
        await page.close();
    }
}

const contactActions = new Map([
    ["Like what you see?", "Let's Connect"],
    ["Want me to reach out?", "Leave Your Details"],
    ["Think we’d be a good fit?", "Let's Talk"],
]);

async function verifyContactInvite(bubble) {
    const question = await bubble.locator(".line").textContent();
    const action = contactActions.get(question);
    assert(action, `Unexpected contact question: ${question}`);
    assert.equal(await bubble.locator("button").textContent(), action);
    assert.equal(await bubble.getByRole("button", { name: action, exact: true }).count(), 1);
    return action;
}

async function verifyContactPrompts(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", { locale: "zh-CN" });
    try {
        await page.clock.install({ time: new Date("2026-06-15T12:00:00Z") });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator(".hotzone-list > li").first().waitFor();
        await page.clock.pauseAt(new Date("2026-06-15T12:00:10Z"));
        const titleBubbles = page.locator(".contact-dock .title-bubble");
        const showTitleBubble = () => page.evaluate(() => document.dispatchEvent(new Event("title-firework-bubble")));
        await showTitleBubble();
        for (const scheme of ["mailto", "tel"]) {
            await showTitleBubble();
            await page.clock.runFor(64);
            const bubble = titleBubbles.first();
            const link = bubble.locator(`a[href^="${scheme}:"]`);
            await link.evaluate(el => el.addEventListener("click", event => event.preventDefault(), { once: true }));
            await link.click();
            assert.equal(await titleBubbles.count(), 2, "Clicking a contact link must leave the bubble intact.");
            const { width } = await bubble.boundingBox();
            await bubble.click({ position: { x: width * 0.4, y: width * 0.84 } });
            assert.equal(await titleBubbles.count(), 1);
            assert.match(await titleBubbles.first().textContent(), /My name is Jack Hao/);
        }
        await page.mouse.move(0, 0);
        await page.clock.fastForward(39_900 - Math.floor(await page.evaluate(() => performance.now())));
        const invites = page.locator(".timed-invite");
        assert.equal(await invites.count(), 0);
        await page.clock.fastForward(200);
        assert.equal(await invites.count(), 1);
        await page.clock.fastForward(20_000);
        assert.equal(await invites.count(), 1, "Desktop reminders still wait 40 seconds.");
        await page.clock.fastForward(20_000);
        await page.clock.fastForward(40_000);
        assert.equal(await invites.count(), 3);
        assert.equal(await page.locator(".is-stacked").count(), 2);
        const top = invites.first();
        const widths = await invites.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().width));
        assert(widths.every(width => width >= 192 && width <= 218));
        const actions = await Promise.all((await invites.all()).map(verifyContactInvite));
        assert.equal(new Set(actions).size, 3, "Each group of three should use all three invitations.");
        await verifyBubbleFilm(top);
        await verifyBubbleOpacity(top, "light");
        await page.locator(".timed-invite:not(.is-stacked) .line").click();
        assert.equal(await invites.count(), 2, "Clicking a parked bubble should dismiss only that invitation.");
        await page.mouse.move(0, 0);
        await page.clock.fastForward(40_000);
        assert.equal(await invites.count(), 3, "Dismissing one invitation must not stop the next reminder.");
        assert.equal(await page.locator(".is-stacked").count(), 2);
        for (let i = 0; i < 4; ++i) await showTitleBubble();
        await page.clock.runFor(64);
        const titleInvite = page.locator(".title-bubble.contact-surface");
        assert.equal(await titleInvite.count(), 1);
        const titleAction = await verifyContactInvite(titleInvite);
        const before = contacts.length;
        await titleInvite.locator("button").focus();
        await page.keyboard.press("Enter");
        await titleInvite.locator("input").fill("draft@example.org");
        await page.clock.fastForward(7000);
        assert(await titleInvite.locator("input").isVisible(), "A focused title prompt cannot expire.");
        await page.keyboard.press("Escape");
        assert.equal(await verifyContactInvite(titleInvite), titleAction);
        await page.keyboard.press("Tab");
        await page.clock.fastForward(7000);
        assert.equal(await titleInvite.count(), 0, "Title prompts expire while timed prompts persist.");
        assert.equal(contacts.length, before, "Escape discards the draft.");
        await invites.last().locator("button").click();
        const input = top.locator("input");
        await input.fill("invalid");
        await page.mouse.click(8, 50);
        assert.equal(await input.getAttribute("aria-invalid"), "true");
        assert.equal(contacts.length, before);
        await page.route(origin + "/ws/analytics/contacts", route => route.fulfill({ status: 503 }), { times: 1 });
        await input.fill("gallery@example.org");
        await page.mouse.click(8, 50);
        await top.getByText(/提交失败/).waitFor();
        assert.equal(contacts.length, before);
        await input.focus();
        await page.mouse.click(8, 50);
        await top.getByText("谢谢，稍后我会联系你。").waitFor();
        assert.equal(contacts.length, before + 1);
        assert.equal(contacts[0].contact, "gallery@example.org");
        await page.clock.fastForward(499);
        assert.equal(await invites.count(), 3);
        await page.clock.fastForward(1);
        assert.equal(await invites.count(), 2);
        await page.clock.fastForward(180);
        assert.equal(await invites.count(), 1);
        await page.clock.fastForward(42_000);
        assert.equal(await invites.count(), 0, "A successful submission should stop further invites.");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        for (let i = 0; i < 3; i++) await showTitleBubble();
        await page.clock.runFor(64);
        assert.equal(await titleInvite.count(), 0, "Submitting keeps the non-form firework messages available.");
        const positions = () => titleBubbles.evaluateAll(elements => elements.map(el => ({
            layer: el.dataset.layer,
            position: el.style.translate,
            depth: el.style.getPropertyValue("--depth-scale"),
            blur: parseFloat(el.style.getPropertyValue("--depth-blur")),
            order: Number(getComputedStyle(el).zIndex),
        })).sort((a, b) => a.layer - b.layer));
        const initial = await positions();
        assert.deepEqual(initial.map(b => b.layer), ["0", "1", "2"]);
        assert(initial[0].blur < initial[1].blur && initial[1].blur < initial[2].blur);
        assert(initial[0].order > initial[1].order && initial[1].order > initial[2].order);
        await page.clock.runFor(1000);
        const later = await positions();
        assert(later.some((b, i) => b.position !== initial[i].position && b.depth !== initial[i].depth));
        assert.deepEqual(errors, []);
        console.log("Timed contacts stack every 40s and disperse in order after a successful blur submission.");
    } finally {
        await page.close();
    }
}

async function verifyMobileContact(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", phone);
    try {
        await page.clock.install();
        await page.reload({ waitUntil: "domcontentloaded" });
        await mobileSampleProject(page, initialMobileYear).tap();
        const modal = page.locator(".mobile-project-dialog[open]");
        await modal.waitFor();
        await page.clock.fastForward(40_000);
        const reminders = modal.locator(".timed-invite");
        const first = await reminders.first().elementHandle();
        const { width } = await first.boundingBox();
        assert(width >= 123 && width <= 141);
        await verifyContactInvite(reminders.first());
        const action = reminders.first().locator("button");
        assert((await action.boundingBox()).height >= 44);
        for (let i = 1; i < 4; i++) await page.clock.fastForward(20_000);
        assert.equal((await first.boundingBox()).width, width, "Stacking must preserve the original diameter.");
        for (let i = 4; i < 12; i++) await page.clock.fastForward(20_000);
        assert.equal(await reminders.count(), 4, "Static reminders should recycle the oldest at the limit.");
        assert.equal(await first.evaluate(el => el.isConnected), false);
        const name = await verifyContactInvite(reminders.first());
        await reminders.first().getByRole("button", { name, exact: true }).tap();
        const field = modal.locator(".timed-invite input");
        await field.fill("mobile@example.org");
        for (let i = 0; i < 6; i++) await page.clock.fastForward(20_000);
        assert.equal(await reminders.count(), 4);
        assert.equal(await field.inputValue(), "mobile@example.org", "Recycling must preserve the draft.");
        await page.touchscreen.tap(80, 450);
        await modal.locator(".timed-invite").getByText(/Thank you/).waitFor();
        assert.equal(contacts[0].contact, "mobile@example.org");
        assert.deepEqual(errors, []);
        console.log("Mobile contact bubbles accept input above the modal and submit on a tap inside the iframe.");
    } finally {
        await page.close();
    }
}

async function verifyFloatingContacts(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU", {
        ...phone, reducedMotion: "no-preference",
    });
    try {
        await page.clock.install({ time: new Date("2026-06-15T12:00:00Z") });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator(".mobile-project-button").first().waitFor();
        await page.clock.pauseAt(new Date("2026-06-15T12:00:10Z"));
        const reminders = page.locator(".contact-dock.is-floating .timed-invite");
        await page.clock.fastForward(39_900 - Math.floor(await page.evaluate(() => performance.now())));
        assert.equal(await reminders.count(), 0, "The first mobile invitation still waits 40 seconds.");
        await page.clock.fastForward(200);
        assert.equal(await reminders.count(), 1);
        const first = await reminders.first().elementHandle();
        const start = await first.boundingBox();
        for (let i = 0; i < 60; ++i) await page.clock.fastForward(100);
        const rising = await first.boundingBox();
        assert(rising.y < start.y - 100 && rising.y > phone.viewport.height / 2);
        assert(rising.x >= 0 && rising.x + rising.width <= phone.viewport.width);
        const btn = await reminders.locator("button").boundingBox();
        await page.touchscreen.tap(btn.x + btn.width / 2, btn.y + btn.height / 2);
        const field = reminders.locator("input");
        await field.fill("draft@example.org");
        const editor = await first.boundingBox();
        assert(editor.width >= 200 && editor.y + editor.height < phone.viewport.height / 2);
        await page.clock.fastForward(59_900 - Math.floor(await page.evaluate(() => performance.now())));
        assert.equal(await reminders.count(), 1);
        await page.clock.fastForward(200);
        assert.equal(await reminders.count(), 2, "Mobile reminders repeat every 20 seconds.");
        await page.clock.fastForward(20_000);
        assert.equal(await reminders.count(), 3);
        const layers = await reminders.evaluateAll(items => items.map(item => item.dataset.layer).sort());
        assert.deepEqual(layers, ["0", "1", "2"]);
        await page.waitForFunction(() => [...document.querySelectorAll(".timed-invite .bubble-film canvas:first-child")]
            .every(canvas => canvas.getContext("2d").getImageData(0, canvas.height / 2, canvas.width, 1)
                .data.some(value => value)), null, { polling: 50 });
        const filmCount = await reminders.evaluateAll(items => new Set(items.map(item =>
            item.querySelector(".bubble-film canvas").toDataURL())).size);
        assert.equal(filmCount, 3, "Each invitation should have its own interference pattern.");
        assert.deepEqual(await first.boundingBox(), editor);
        assert.equal(await field.inputValue(), "draft@example.org");
        await page.evaluate(() => document.dispatchEvent(new Event("title-firework-bubble")));
        await page.clock.runFor(200);
        const firework = page.locator(".contact-dock.is-floating .title-bubble");
        assert.equal(await firework.count(), 1);
        assert.equal(await firework.getAttribute("data-layer"), "0");
        assert.deepEqual(await first.boundingBox(), editor, "Fireworks cannot move an open form.");
        const position = () => firework.evaluate(el => el.style.translate);
        const playback = () => firework.evaluate(el => getComputedStyle(el.querySelector(".bubble-film canvas + canvas")).animationPlayState);
        const pausedAt = await position();
        await setPageHidden(page, true);
        assert.equal(await playback(), "paused");
        await page.clock.fastForward(60_000);
        assert.equal(await reminders.count(), 3);
        assert.equal(await position(), pausedAt, "Hidden time must not move or expire a firework bubble.");
        await setPageHidden(page, false);
        assert.equal(await playback(), "running");
        await page.clock.runFor(250);
        assert.notEqual(await position(), pausedAt);
        await page.keyboard.press("Escape");
        assert(Math.abs((await first.boundingBox()).width - start.width) < 0.1);
        assert.deepEqual(errors, []);
        console.log("Mobile invitations rise, protect the editor across arrivals and use three depth planes.");
    } finally {
        await page.close();
    }
}

async function verifyAnalyticsAdmin(browser, origin) {
    contacts.unshift({ id: "a".repeat(24), ip: "1.1.1.1", contact: "delete@example.org",
        submittedAt: "2026-12-12T18:00:00Z" });
    const { page, errors } = await openPage(browser, origin, "/analytics.html", { timezoneId: "America/New_York" });
    try {
        const imagery = /^https:\/\/services\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile\//;
        const tilePaths = new Set();
        await page.route(imagery, (route) => {
            const url = new URL(route.request().url());
            assert.match(url.pathname, /\/tile\/\d+\/\d+\/\d+$/);
            assert.equal(url.search, "");
            tilePaths.add(url.pathname);
            return route.fulfill({
                contentType: "image/svg+xml",
                body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#161f32"/></svg>',
            });
        });
        const statsURL = `${origin}/ws/analytics/admin/stats`;
        const password = page.getByLabel("Password");
        await password.waitFor();
        assert.equal((await page.request.get(statsURL)).status(), 401);

        await password.fill(testPassword);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.getByText(projects[0].name, { exact: true }).waitFor();
        await page.locator("#chart-plot svg").waitFor();
        const firstContact = page.locator("#contacts-rows tr").first();
        await firstContact.getByText("delete@example.org").waitFor();
        const cells = await firstContact.locator("td").allTextContents();
        assert.deepEqual(cells.slice(0, 3), ["1", "1.1.1.1", "delete@example.org"]);
        assert.match(cells[3], /1:00:00 PM/);
        const confirmContact = page.locator("#contact-delete-dialog");
        await firstContact.getByRole("button").click();
        await confirmContact.getByRole("button", { name: "Cancel" }).click();
        assert.equal(contacts[0].contact, "delete@example.org");
        await firstContact.getByRole("button").click();
        await confirmContact.getByRole("button", { name: "Delete submission" }).click();
        await page.locator("#contacts-status").filter({ hasText: "Submission deleted." }).waitFor();
        assert(!contacts.some(item => item.contact === "delete@example.org"));
        const summary = page.locator("#summary-period");
        const summarySelect = page.getByLabel("Summary period", { exact: true });
        const readSummaryCounts = () => page.locator("#visit-count, #project-count").allTextContents();
        const chartRange = page.locator("#chart-range");
        const currentOption = summarySelect.locator('option[value="0"]');
        assert.equal(await summarySelect.inputValue(), "0");
        assert.deepEqual(await readSummaryCounts(), ["7", "3"]);
        assert.equal(await page.locator("#visit-count + .total-note").textContent(), "New visits count once per IP and interval");
        assert.equal(await summary.textContent(), "Today · Jan 6, 2027 · 22 hours elapsed");
        assert.equal(await currentOption.textContent(), "Jan 6, 2027 (current)");
        assert.match(await chartRange.textContent(), /Jan 6, 2027.*00:00.*Jan 7, 2027.*00:00/);
        assert.equal(await page.locator("#chart-rows tr").count(), 3);
        const rankTitle = page.locator("#ranking .rank-label");
        const rankViews = page.locator("#ranking .rank-views");
        assert.equal(await rankTitle.textContent(), projects[0].name);
        assert.equal(await rankViews.textContent(), "3 views");
        assert.match(await page.locator("#ranking .rank-sources").textContent(), /hrjlhy\.com 1 · Résumé 2/);
        assert.equal(analyticsPeriods.at(-1), "day");
        assert.equal(analyticsZones.at(-1), "America/New_York");
        const zone = page.getByLabel("Time zone", { exact: true });
        assert.equal(await zone.inputValue(), "system");
        for (const width of [320, 390, 700, 820, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
            const layout = await page.locator(".dashboard-controls").evaluate((controls) => {
                const bounds = controls.getBoundingClientRect();
                const group = controls.querySelector(".period-select");
                const items = [...controls.querySelectorAll("select, .period-select label")];
                return {
                    fits: controls.scrollWidth <= controls.clientWidth && items.every((item) => {
                        const { left, right } = item.getBoundingClientRect();
                        return left >= bounds.left && right <= bounds.right;
                    }),
                    sameRow: [...controls.children].every((child) =>
                        Math.abs(child.getBoundingClientRect().bottom - group.getBoundingClientRect().bottom) < 1),
                };
            });
            assert(layout.fits, `Every filter should fit on a ${width}px viewport without horizontal scrolling.`);
            if (width >= 820) assert(layout.sameRow, `The filters should share one row on a ${width}px viewport.`);
        }
        await summarySelect.selectOption("1");
        await rankTitle.filter({ hasText: projects[1].name }).waitFor();
        assert.equal(await rankViews.textContent(), "1 views");
        const row = page.getByRole("row").filter({ hasText: visitorIp });
        await row.getByText(/9:00 AM/).waitFor();

        const signedInContext = await browser.newContext({ storageState: await page.context().storageState() });
        const signedInGallery = await signedInContext.newPage();
        try {
            await signedInGallery.route(/^https?:\/\//, (route) =>
                new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
            const before = visitorVisits.length;
            const visit = signedInGallery.waitForResponse((response) => response.url() === origin + "/ws/analytics/events" &&
                response.request().postDataJSON()?.type === "visit");
            await signedInGallery.goto(origin + "/?noWebGPU", { waitUntil: "domcontentloaded" });
            assert.equal((await visit).status(), 204);
            assert.equal(visitorVisits.length, before, "A signed-in browser's real gallery request should be excluded.");
        } finally {
            await signedInContext.close();
        }

        const exclusionSettings = page.locator("#analytics-owner-ips");
        await exclusionSettings.getByText("My IP exclusions", { exact: true }).click();
        const exclusions = exclusionSettings.getByRole("list", { name: "Excluded IPs" });
        await exclusionSettings.getByRole("button", { name: "Exclude current IP" }).click();
        await exclusions.getByText("1.1.1.1", { exact: true }).waitFor();
        await exclusionSettings.getByLabel("Public IP address", { exact: true }).fill(visitorIp);
        await exclusionSettings.getByRole("button", { name: "Add IP", exact: true }).click();
        await exclusions.getByText(visitorIp, { exact: true }).waitFor();
        await page.locator("#project-count").filter({ hasText: /^0$/ }).waitFor();
        assert.deepEqual(await readSummaryCounts(), ["2", "0"]);
        assert.equal(await rankViews.count(), 0);
        assert.equal(await summarySelect.inputValue(), "1");
        await row.waitFor({ state: "hidden" });
        await page.getByText("No mapped locations match these filters.", { exact: true }).waitFor();
        await exclusionSettings.getByRole("button", { name: "Remove current IP exclusion", exact: true }).click();
        await exclusions.getByText("1.1.1.1", { exact: true }).waitFor({ state: "hidden" });
        await exclusionSettings.getByRole("button", { name: "Exclude current IP", exact: true }).waitFor();
        assert.deepEqual(await exclusions.locator("code").allTextContents(), [visitorIp]);
        await exclusions.getByRole("button", { name: "Remove exclusion for " + visitorIp }).click();
        await rankViews.filter({ hasText: /^1 views$/ }).waitFor();
        assert.deepEqual(await readSummaryCounts(), ["4", "1"]);
        await row.waitFor();
        await exclusions.waitFor({ state: "hidden" });
        await exclusionSettings.getByText("My IP exclusions", { exact: true }).click();

        const crawlerSettings = page.locator("#analytics-crawler-exclusions");
        await crawlerSettings.getByText("Crawler/Bot Exclusion", { exact: true }).click();
        const crawlerList = crawlerSettings.locator("#crawler-exclusion-list");
        await crawlerList.getByText("Known crawler", { exact: true }).waitFor();
        await crawlerList.getByText("Suspected automation", { exact: true }).waitFor();
        await crawlerSettings.getByLabel("Public IP address", { exact: true }).fill(visitorIp);
        await crawlerSettings.getByRole("button", { name: "Exclude IP", exact: true }).click();
        const restore = crawlerList.getByRole("button", { name: "Restore " + visitorIp, exact: true });
        await restore.waitFor();
        await row.waitFor({ state: "hidden" });
        await page.getByText("No mapped locations match these filters.", { exact: true }).waitFor();
        await page.locator("#visit-count").filter({ hasText: /^2$/ }).waitFor();
        await restore.click();
        await crawlerList.getByRole("button", { name: "Exclude " + visitorIp, exact: true }).waitFor();
        await row.waitFor();
        await page.locator("#visit-count").filter({ hasText: /^4$/ }).waitFor();
        await crawlerSettings.getByText("Crawler/Bot Exclusion", { exact: true }).click();

        await zone.selectOption("Asia/Tokyo");
        await page.locator("#chart-range").filter({ hasText: "Asia/Tokyo" }).waitFor();
        assert.equal(await summary.textContent(), "Jan 6, 2027");
        assert.equal(await currentOption.textContent(), "Jan 7, 2027 (current)");
        await summarySelect.selectOption("2");
        assert.equal(await summary.textContent(), "Jan 5, 2027");
        assert.deepEqual(await readSummaryCounts(), ["1", "0"]);
        await chartRange.filter({ hasText: /Jan 5, 2027.*00:00.*Jan 6, 2027.*00:00/ }).waitFor();
        await page.locator("#ranking-empty").waitFor();
        await summarySelect.selectOption("0");
        assert.equal(await summary.textContent(), "Today · Jan 7, 2027 · 12 hours elapsed");
        assert.deepEqual(await readSummaryCounts(), ["7", "3"]);
        await summarySelect.selectOption("1");
        await row.getByText(/10:00 PM/).waitFor();
        assert.equal(analyticsZones.at(-1), "Asia/Tokyo");

        for (const [label, period, previousLabel, previousCounts, currentLabel, currentCounts, optionLabel, axisLabel, range] of [
            ["Hourly", "hour", /11:00.*12:00/, ["8", "3"], /^This hour.*27 minutes elapsed$/, ["3", "1"], /12:00.*13:00/, /^11:00$/, /11:00.*12:00/],
            ["Weekly", "week", /^Dec 28.*Jan 3/, ["3", "1"], /^This week.*3 days elapsed$/, ["8", "3"], /Jan 4.*10/, /^Dec 28$/, /Dec 28.*Jan 3/],
            ["Monthly", "month", /^December 2026$/, ["2", "2"], /^This month · January 2027 · Day 7$/, ["9", "2"], /^January 2027/, /^Dec 4.*22:00$/, /Dec 4, 2026.*22:00.*Dec 31, 2026/],
        ]) {
            const query = new URLSearchParams({ period, timeZone: "Asia/Tokyo", summary: "1" });
            const switched = page.waitForResponse((response) => response.url() === `${statsURL}?${query}`);
            await page.getByText(label, { exact: true }).click();
            assert.equal((await switched).status(), 200);
            assert.equal(analyticsPeriods.at(-1), period);
            await summary.filter({ hasText: previousLabel }).waitFor();
            await chartRange.filter({ hasText: range }).waitFor();
            assert.deepEqual(await readSummaryCounts(), previousCounts);
            assert.equal(await rankTitle.textContent(), projects[1].name);
            assert.equal(await rankViews.textContent(), previousCounts[1] + " views");
            assert.match(await currentOption.textContent(), optionLabel);
            assert.match(await page.locator(".chart-time-label").first().textContent(), axisLabel);
            await summarySelect.selectOption("0");
            assert.match(await summary.textContent(), currentLabel);
            assert.deepEqual(await readSummaryCounts(), currentCounts);
            await summarySelect.selectOption("1");
        }

        await summarySelect.selectOption("all");
        await page.locator("#visit-count").filter({ hasText: /^1,234$/ }).waitFor();
        await page.locator('#report[aria-busy="false"]').waitFor();
        assert.match(await chartRange.textContent(), /Dec 4, 2026.*22:00/);
        for (const [label, period] of [["Hourly", "hour"], ["Daily", "day"], ["Weekly", "week"], ["Monthly", "month"]]) {
            const query = new URLSearchParams({ period, timeZone: "Asia/Tokyo", summary: "all" });
            const switched = page.waitForResponse((response) => response.url() === `${statsURL}?${query}`);
            await page.getByText(label, { exact: true }).click();
            assert.equal((await switched).status(), 200);
            await page.locator('#report[aria-busy="false"]').waitFor();
            assert.equal(await summarySelect.inputValue(), "all");
            assert.match(await summary.textContent(), /^All time · Since Dec 4, 2026.*22:00/);
            assert.match(await page.locator(".chart-time-label").first().textContent(), /Dec 4.*22:00/);
            assert.deepEqual(await readSummaryCounts(), ["1,234", "456"]);
            assert.equal(await rankViews.textContent(), "456 views");
        }

        await row.waitFor();
        await row.getByText(/Mobile/).waitFor();
        await row.getByText("~1m 10s", { exact: true }).waitFor();
        await page.getByRole("columnheader", { name: "Source / Entry", exact: true }).waitFor();
        const arrival = row.locator(".visitor-arrival");
        assert.equal(await arrival.locator("span").textContent(), "news.example");
        assert.equal(await arrival.locator("small").textContent(), "WebGPU 3D GIS Dashboard");

        const historyPath = "/ws/analytics/admin/visitors/history";
        const historyResponse = page.waitForResponse((response) => new URL(response.url()).pathname === historyPath + "/overview");
        await row.hover();
        assert.equal((await historyResponse).status(), 200);
        const history = page.locator("#visitor-history-popover");
        const detail = history.locator("#visitor-history-detail");
        const bars = history.locator(".visitor-history-bucket");
        const selectedBars = history.locator('.visitor-history-bucket[aria-pressed="true"]');
        const visits = history.locator("#visitor-history-rows tr");
        await history.getByRole("heading", { name: "All entries", exact: true }).waitFor();
        assert.equal(await bars.count(), 3);
        assert.equal(await selectedBars.count(), 0);
        assert.equal(await visits.count(), 4);
        assert(await history.getByRole("columnheader", { name: "Start time", exact: true }).isHidden());
        await visits.filter({ hasText: "Homepage" }).getByText("~35s", { exact: true }).waitFor();
        const latestInterval = page.waitForResponse((response) => new URL(response.url()).pathname === historyPath);
        await bars.last().click();
        assert.equal((await latestInterval).status(), 200);
        assert.deepEqual(visitorHistoryRequests.at(-1), {
            ip: visitorIp, range: "30d", page: 1, bucketStart: new Date("2026-05-31T13:00:00Z"), intervalMinutes: 15,
        });
        await history.locator("#visitor-history-count").filter({ hasText: "2 visits" }).waitFor();
        await detail.getByText("WebGPU 3D GIS Dashboard", { exact: true }).waitFor();
        await detail.getByText(endYear + " Project menu", { exact: true }).waitFor();
        await detail.getByText(/17s/).waitFor();
        assert.equal(await visits.count(), 2);
        assert.deepEqual(await visits.locator(".visitor-history-visit-select").allTextContents(), ["10:00:00 PM", "10:00:00 PM"]);
        assert.deepEqual(await visits.locator(".visitor-history-duration-bar").evaluateAll((items) =>
            items.map((item) => item.style.width)), ["36%", "100%"]);
        await visits.getByRole("button", { name: /Concurrent visit/ }).click();
        await detail.getByText("Concurrent visit", { exact: true }).waitFor();
        await detail.getByText("Page breakdown not recorded.", { exact: true }).waitFor();
        assert.equal(await selectedBars.count(), 1);
        await bars.first().click();
        await visits.getByRole("button", { name: /Earlier entry/ }).click();
        await detail.getByText("Earlier entry", { exact: true }).waitFor();
        assert.equal(await visits.count(), 2);
        await bars.nth(1).click();
        await detail.getByText("Duration unknown", { exact: true }).waitFor();
        await visits.getByText("Unknown", { exact: true }).waitFor();
        await history.click({ position: { x: 8, y: 60 } });
        await history.getByRole("heading", { name: "All entries", exact: true }).waitFor();
        assert.equal(await selectedBars.count(), 0);
        assert.equal(await visits.count(), 4);
        await page.keyboard.press("Escape");
        await history.waitFor({ state: "hidden" });
        await row.getByRole("button", { name: "Visit history for " + visitorIp, exact: true }).press("Enter");
        await history.waitFor();
        await page.keyboard.press("Escape");
        await history.waitFor({ state: "hidden" });

        const basemap = await page.request.get(origin + "/resources/visitor-world.svg");
        assert.equal(basemap.status(), 200);
        assert.match(basemap.headers()["content-type"], /image\/svg\+xml/);
        const map = page.locator("#visitor-map");
        const mapView = async () => (await map.getAttribute("viewBox")).split(" ").map(Number);
        await page.locator("#geo-satellite-credit").waitFor();
        assert(await page.locator("#geo-outline-credit").isHidden());
        const homeView = await mapView();
        assert(homeView[1] > 0);
        await page.locator('#geo-satellite-tiles image[href*="/tile/"]:not([href$="/0/0/0"])').first().waitFor({ state: "attached" });
        const pin = page.getByRole("button", { name: /Seattle, United States · 6 visits/ });
        const pinPosition = (locator) => locator.evaluate((element) => {
            const { e, f } = element.transform.baseVal.getItem(0).matrix;
            return [e, f];
        });
        const [pinX, pinY] = await pinPosition(pin);
        assert(Math.abs(pinX - 160.19) < 0.1 && Math.abs(pinY - 349.26) < 1);
        await page.getByRole("button", { name: "Zoom in", exact: true }).click();
        const zoomed = await mapView();
        assert(zoomed[2] < 1000);
        await map.press("ArrowLeft");
        assert((await mapView())[0] < zoomed[0]);
        await map.scrollIntoViewIfNeeded();
        const bounds = await map.boundingBox();
        const beforePan = await mapView();
        const point = { x: bounds.x + bounds.width * 0.7, y: bounds.y + bounds.height * 0.5 };
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x - 65, point.y);
        await page.mouse.up();
        assert((await mapView())[0] > beforePan[0]);
        await page.getByRole("button", { name: "Zoom out", exact: true }).click();
        assert.deepEqual(await mapView(), homeView);
        await page.getByRole("button", { name: "Zoom in", exact: true }).click();
        await page.getByRole("button", { name: "Reset map", exact: true }).click();
        assert.deepEqual(await mapView(), homeView);
        assert(tilePaths.size > 1);
        await pin.press("Enter");
        await page.locator("#geo-selection").getByText(/6 visits · 1 IP/).waitFor();
        await history.getByRole("heading", { name: "Visit history " + visitorIp }).waitFor();
        await history.getByRole("heading", { name: "All entries", exact: true }).waitFor();
        await page.locator("#visitor-rows .is-map-active").getByText(visitorIp, { exact: true }).waitFor();
        assert(await history.getByLabel("IP at this location").isHidden());
        await page.keyboard.press("Escape");
        await history.waitFor({ state: "hidden" });
        assert.equal(await page.locator("#visitor-rows .is-map-match").count(), 0);

        const range = page.getByLabel("Period", { exact: true });
        await range.selectOption("7d");
        const multiPin = page.getByRole("button", { name: /Seattle, United States · 15 visits · 3 IPs/ });
        await multiPin.waitFor();
        const chartValues = (chartId) => page.locator(`#visitor-${chartId}-chart .visitor-chart-value`).allTextContents();
        assert.deepEqual(await chartValues("visits"), ["6", "5", "4"]);
        assert.deepEqual(await chartValues("devices"), ["2", "1", "1"]);
        assert.deepEqual(await chartValues("active"), ["~1m 10s", "~42s"]);
        const visitorTable = page.getByRole("table", { name: "Visitor IP activity" });
        const ipHeader = visitorTable.getByRole("columnheader", { name: "IP address", exact: true });
        const visitHeader = visitorTable.getByRole("columnheader", { name: "Visits", exact: true });
        const ipOrder = (expected) => page.waitForFunction((addresses) =>
            [...document.querySelectorAll("#visitor-rows tr td:first-child code")].map((cell) => cell.textContent).join(",") ===
                addresses.join(","), expected);
        const ipSort = ipHeader.getByRole("button");
        const resetSort = page.getByRole("button", { name: "Reset sort" });
        assert(await resetSort.isDisabled());
        await ipSort.click();
        await ipOrder([visitorIp, nearbyIps[1]]);
        assert.equal(await ipHeader.getAttribute("aria-sort"), "ascending");
        await ipSort.press("Enter");
        await ipOrder(nearbyIps);
        assert.equal(await ipHeader.getAttribute("aria-sort"), "descending");
        await page.locator("#visitor-next").click();
        await ipOrder([visitorIp]);
        assert.equal(await ipHeader.getAttribute("aria-sort"), "descending");
        assert.deepEqual(await chartValues("visits"), ["6", "5", "4"]);
        await page.getByRole("heading", { name: "Visitor IPs", exact: true }).click();
        await ipOrder([visitorIp]);
        assert.equal(await ipHeader.getAttribute("aria-sort"), "descending");
        await resetSort.press("Enter");
        await ipOrder([visitorIp, nearbyIps[0]]);
        assert(await resetSort.isDisabled());
        assert.equal(await ipHeader.getAttribute("aria-sort"), null);
        assert.equal(await visitHeader.getAttribute("aria-sort"), "descending");
        const lastSeen = page.getByRole("columnheader", { name: "Last seen (Asia/Tokyo)", exact: true });
        await lastSeen.getByRole("button").click();
        await ipOrder([...nearbyIps].reverse());
        assert.equal(await lastSeen.getAttribute("aria-sort"), "ascending");
        assert.equal(await visitorTable.getByRole("columnheader", { name: "Actions", exact: true }).getByRole("button").count(), 0);
        await multiPin.locator("circle").click();
        const ipPicker = history.getByLabel("IP at this location");
        await ipPicker.waitFor();
        assert.equal(await lastSeen.getAttribute("aria-sort"), "ascending");
        assert.deepEqual(await ipPicker.locator("option").allTextContents(), [...nearbyIps].reverse().concat(visitorIp));
        assert.equal(await page.locator("#visitor-rows .is-map-match").count(), 2);
        await ipPicker.selectOption(nearbyIps[0]);
        await page.locator("#visitor-rows .is-map-active").getByText(nearbyIps[0], { exact: true }).waitFor();
        const otherIpHistory = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return url.pathname === historyPath + "/overview" && url.searchParams.get("ip") === visitorIp &&
                url.searchParams.get("range") === "7d";
        });
        await ipPicker.selectOption(visitorIp);
        assert.equal((await otherIpHistory).status(), 200);
        await history.getByRole("heading", { name: "Visit history " + visitorIp }).waitFor();
        await page.locator("#visitor-rows .is-map-active").getByText(visitorIp, { exact: true }).waitFor();
        await page.locator("#visitor-page-label").getByText("3–3 of 3 IPs").waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        assert(await page.locator("#visitor-map").isVisible());
        await page.setViewportSize({ width: 1440, height: 900 });
        await range.selectOption("30d");
        await history.waitFor({ state: "hidden" });
        await pin.waitFor();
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
        await page.locator("#visitor-visits-chart").getByText("No matching visits.").waitFor();
        assert.deepEqual(searches, ["Seattle", "Singapore"]);
        page.off("request", recordSearch);
        const ipMatch = page.waitForResponse((response) => isVisitorSearch(new URL(response.url()), visitorIp));
        await search.fill(visitorIp);
        assert.equal((await ipMatch).status(), 200);
        await row.waitFor();
        assert.deepEqual(await chartValues("visits"), ["6"]);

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

        await page.route(imagery, (route) => route.abort());
        const failedOverview = page.waitForEvent("requestfailed", (request) => imagery.test(request.url()));
        await page.reload({ waitUntil: "domcontentloaded" });
        await failedOverview;
        await page.getByText(projects[0].name, { exact: true }).waitFor();
        assert.equal(await zone.inputValue(), "Asia/Tokyo");
        await page.locator("#geo-outline-credit").waitFor();
        assert(await page.locator("#geo-satellite-credit").isHidden());
        assert.deepEqual(await mapView(), [0, 0, 1000, 500]);
        await page.getByRole("button", { name: "Sign out" }).click();
        await password.waitFor();
        assert.equal(await page.locator("#contacts-rows tr").count(), 0);
        assert.equal((await page.request.get(statsURL)).status(), 401);
        assert.deepEqual(errors, []);
        console.log("Analytics admin loads keyless satellite tiles, aligns visitor pins, and falls back to the outline map when imagery is unavailable.");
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
        [verifyInitialProjectList],
        [verifyGpuGallery, ["--enable-unsafe-webgpu", "--use-angle=swiftshader"]],
        [verifyProjectListScroll, ["--enable-unsafe-webgpu", "--use-angle=swiftshader"]],
        [verifyMobileGpuTimeline, ["--enable-unsafe-webgpu", "--use-angle=swiftshader"]],
        [verifyConceptReveal, ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"]],
        [verifyGalleryTheme],
        [verifyPortfolioCard],
        [verifyMobileGallery],
        [verifyMobileTitleEffects],
        [verifyMobilePreviewOrientation],
        [verifyFallbackGallery],
        [verifyProjectBubbleSelection],
        [verifyVisibleVisitTime],
        [verifyPreviewPlayback],
        [verifySharedProject],
        [(browser, site) => verifySharedProject(browser, site, { mobile: true })],
        [verifyContactPrompts],
        [verifyMobileContact],
        [verifyFloatingContacts],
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
