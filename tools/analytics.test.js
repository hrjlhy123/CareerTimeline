import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import express from "express";
import { getAnalyticsClientIp, normalizePublicIp } from "./analytics-client-ip.js";
import { createAnalyticsRouter } from "./analytics-router.js";
import { createAnalyticsStore } from "./analytics-store.js";
import { createAnalyticsVisitorStore, parseVisitorHistoryDeletion } from "./analytics-visitor-store.js";

const mount = "/ws/analytics";
const testPassword = "analytics-test-password";

async function startAnalytics(context, options) {
    const app = express();
    app.use(mount, createAnalyticsRouter(options));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    context.after(() => new Promise((resolve) => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;

    return (path, { payload, headers = {} } = {}) => new Promise((resolve, reject) => {
        const body = JSON.stringify(payload);
        const outgoing = httpRequest(origin + mount + path, {
            method: body === undefined ? "GET" : "POST",
            headers: body === undefined ? headers : { origin, "content-type": "application/json", ...headers },
        }, (response) => {
            const chunks = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, {
                status: response.statusCode, headers: response.headers,
            })));
        });
        outgoing.on("error", reject);
        outgoing.end(body);
    });
}

test("analytics guards stats and validates and revokes the admin session", async (context) => {
    let now = Date.UTC(2026, 0, 1);
    const sample = { totalVisits: 0, totalProjectViews: 0, series: [], projects: [] };
    const reportZones = [];
    const request = await startAnalytics(context, {
        password: testPassword,
        now: () => now,
        store: { stats: (period, zone) => { assert.equal(period, "day"); reportZones.push(zone); return sample; } },
    });

    const anonymous = await request("/admin/session");
    assert.equal(anonymous.headers.get("cache-control"), "no-store");
    assert.deepEqual(await anonymous.json(), { authenticated: false, configured: true });
    assert.equal((await request("/admin/stats")).status, 401);

    const login = await request("/admin/login", { payload: { password: testPassword } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /; Path=\/ws\/analytics\/admin;/);
    assert.match(cookie, /; HttpOnly;/);
    assert.match(cookie, /; SameSite=Strict/);
    assert.equal(cookie.includes("; Secure"), false);
    const headers = { cookie: cookie.split(";")[0] };
    assert.deepEqual(await (await request("/admin/session", { headers })).json(), {
        authenticated: true,
        configured: true,
    });
    assert.deepEqual(await (await request("/admin/stats", { headers })).json(), sample);
    assert.equal((await request("/admin/stats?period=unsupported", { headers })).status, 400);
    assert.equal((await request("/admin/stats?timeZone=Asia/Unknown", { headers })).status, 400);
    assert.equal((await request("/admin/stats?timeZone=america/new_york", { headers })).status, 200);
    assert.deepEqual(reportZones, ["UTC", "America/New_York"]);

    assert.equal((await request("/admin/logout", { payload: {}, headers })).status, 204);
    assert.equal((await request("/admin/stats", { headers })).status, 401);

    const secondLogin = await request("/admin/login", { payload: { password: testPassword } });
    assert.equal(secondLogin.status, 200);
    const newerSession = secondLogin.headers.get("set-cookie").split(";")[0];
    now += 4 * 60 * 60 * 1000;
    assert.equal((await request("/admin/stats", { headers: { cookie: newerSession } })).status, 401);
});

test("analytics reports missing password configuration before sign-in", async (context) => {
    const request = await startAnalytics(context, { store: {} });
    const session = await request("/admin/session");
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), { authenticated: false, configured: false });

    const login = await request("/admin/login", { payload: { password: testPassword } });
    assert.equal(login.status, 503);
    assert.equal((await login.json()).code, "ANALYTICS_PASSWORD_UNSET");
    assert.equal((await request("/admin/stats")).status, 401);
});

test("analytics rejects cross-origin writes, limits login attempts, and sets Secure cookies for HTTPS", async (context) => {
    let now = Date.UTC(2026, 0, 1);
    const events = [];
    const request = await startAnalytics(context, {
        password: testPassword,
        now: () => now,
        store: {
            record(event) {
                events.push(event);
                return event.type === "visit" || event.name === "Example";
            },
        },
    });

    assert.equal((await request("/events", {
        payload: { type: "visit" }, headers: { origin: "https://other.example" },
    })).status, 403);
    assert.equal((await request("/events", {
        payload: { type: "visit" }, headers: { "sec-fetch-site": "same-site" },
    })).status, 403);
    assert.equal((await request("/events", {
        payload: { type: "visit" }, headers: { "content-type": "text/plain" },
    })).status, 415);
    assert.deepEqual(events, []);

    assert.equal((await request("/events", { payload: { type: "visit" } })).status, 204);
    assert.equal((await request("/events", {
        payload: { type: "project", year: "2026", name: "Example" },
    })).status, 400);
    assert.equal((await request("/events", {
        payload: { type: "project", year: 2026, name: "Missing" },
    })).status, 404);
    assert.deepEqual(events, [{ type: "visit" }, { type: "project", year: 2026, name: "Missing" }]);

    for (let attempt = 0; attempt < 5; attempt++) {
        const result = await request("/admin/login", {
            payload: { password: "incorrect" }, headers: { "x-forwarded-for": `192.0.2.${attempt}` },
        });
        assert.equal(result.status, 401);
    }
    const proxyHeaders = { origin: "https://example.test", host: "example.test", "sec-fetch-site": "same-origin" };
    const credentials = { password: testPassword };
    const limited = await request("/admin/login", { payload: credentials, headers: proxyHeaders });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "900");
    now += 15 * 60 * 1000;
    const allowed = await request("/admin/login", { payload: credentials, headers: proxyHeaders });
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get("set-cookie"), /; Secure;/);
});

test("analytics counts only real projects and fills UTC stats buckets around calendar boundaries", async () => {
    const updates = [];
    const queries = [];
    const project = { name: "Example", year: 2026 };
    const monday = new Date("2026-02-23T00:00:00.000Z");
    const db = { collection: (name) => name === "projects" ? {
        findOne: async (query) => query.name === project.name && query.year === project.year ? { _id: 1 } : null,
    } : {
        updateOne: async (...args) => { updates.push(args); },
        aggregate: (pipeline) => {
            queries.push(pipeline);
            const unit = pipeline[2].$facet.series[0].$group._id.$dateTrunc.unit;
            const bucketStarts = unit === "week"
                ? Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2026, 1, 23 + 7 * (index - 11))))
                : Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2025, index + 3, 1)));
            return { toArray: async () => [{
                bucketStarts,
                series: [{ _id: monday, visits: 5, projectViews: 2 }],
                projects: [{ _id: project, views: 2 }],
            }] };
        },
    } };
    const store = createAnalyticsStore(db, "projects", () => Date.UTC(2026, 2, 1, 0, 15));

    assert.equal(await store.record({ ...project, type: "project" }), true);
    assert.equal(await store.record({ ...project, type: "project", name: "Missing" }), false);
    assert.deepEqual(updates, [[
        { _id: { ...project, type: "project", bucket: new Date("2026-03-01T00:00:00.000Z") } },
        { $inc: { count: 1 }, $setOnInsert: { bucket: new Date("2026-03-01T00:00:00.000Z") } },
        { upsert: true },
    ]]);

    const week = await store.stats("week");
    assert.equal(week.series.length, 12);
    assert.deepEqual(week.series[0], { bucket: "2025-12-08T00:00:00.000Z", visits: 0, projectViews: 0 });
    assert.deepEqual(week.series.at(-1), { bucket: monday.toISOString(), visits: 5, projectViews: 2 });
    assert.deepEqual(week.projects, [{ ...project, views: 2 }]);
    assert.equal(week.totalVisits, 5);
    assert.equal(week.totalProjectViews, 2);
    assert.deepEqual(queries[0][0].$match.bucket.$lt, new Date("2026-03-02T00:00:00.000Z"));
    assert.equal(queries[0][2].$facet.series[0].$group._id.$dateTrunc.startOfWeek, "Monday");

    const month = await store.stats("month");
    assert.equal(month.series.length, 12);
    assert.equal(month.series[0].bucket, "2025-04-01T00:00:00.000Z");
    assert.equal(month.series.at(-1).bucket, "2026-03-01T00:00:00.000Z");

    await store.stats("month", "America/New_York");
    assert.equal(queries[2][2].$facet.series[0].$group._id.$dateTrunc.timezone, "America/New_York");
    assert.equal(queries[2][3].$set.bucketStarts.$map.in.$dateTrunc.date.$dateAdd.timezone, "America/New_York");
});

test("visitor IPs are canonical and forwarding is trusted only from the configured loopback proxy", () => {
    const forwarded = { "x-careertimeline-client-ip": "::ffff:808:808", "x-forwarded-for": "9.9.9.9" };
    const local = { socket: { remoteAddress: "::ffff:127.0.0.1" }, headers: forwarded };
    assert.equal(getAnalyticsClientIp(local), null);
    assert.equal(getAnalyticsClientIp(local, true), "8.8.8.8");
    assert.equal(getAnalyticsClientIp({ ...local, socket: { remoteAddress: "1.1.1.1" } }, true), "1.1.1.1");
    assert.equal(getAnalyticsClientIp({ ...local, headers: { "x-forwarded-for": "8.8.8.8" } }, true), null);
    assert.equal(normalizePublicIp("8.8.8.8, 9.9.9.9"), null);
    assert.equal(normalizePublicIp("192.168.1.2"), null);
    assert.equal(normalizePublicIp("::1"), null);
    assert.equal(normalizePublicIp("2001:4860:4860:0:0:0:0:8888"), "2001:4860:4860::8888");
});

test("visitor records, block actions and targeted history deletion are restricted to the admin", async (context) => {
    const visits = [], blockActions = [], closedSockets = [], deletions = [];
    const clientIp = (req) => getAnalyticsClientIp(req, true);
    const client = { "x-careertimeline-client-ip": "8.8.8.8" };
    const request = await startAnalytics(context, {
        password: testPassword,
        clientIp,
        onIpBlocked: (ip) => closedSockets.push(ip),
        store: { record: async () => true },
        visitors: {
            async recordVisit(ip) { visits.push(ip); },
            async list(filters) { return { filters }; },
            async setBlocked(...args) { blockActions.push(args); },
            async deleteHistory(selection) { deletions.push(selection); return 4; },
        },
    });

    assert.equal((await request("/events", { payload: { type: "visit" }, headers: client })).status, 204);
    assert.equal((await request("/events", {
        payload: { type: "project", year: 2026, name: "Example" }, headers: client,
    })).status, 204);
    assert.deepEqual(visits, ["8.8.8.8"]);

    assert.equal((await request("/admin/visitors")).status, 401);
    assert.equal((await request("/admin/visitors/history/delete", { payload: { olderThan: "3m" } })).status, 401);
    const login = await request("/admin/login", { headers: client, payload: { password: testPassword } });
    const headers = { ...client, cookie: login.headers.get("set-cookie").split(";")[0] };
    const response = await request("/admin/visitors?range=all&status=blocked&search=Seattle&page=2", { headers });
    assert.deepEqual(await response.json(), {
        filters: { range: "all", status: "blocked", search: "Seattle", page: 2 },
        currentIp: "8.8.8.8",
    });
    assert.equal((await request("/admin/visitors?status=all&status=blocked", { headers })).status, 400);

    const blockURL = "/admin/visitors/block";
    assert.equal((await request(blockURL, { headers, payload: { ip: "::ffff:808:808", blocked: true } })).status, 409);
    assert.equal((await request(blockURL, { headers, payload: { ip: "8.8.4.4/24", blocked: true } })).status, 400);
    assert.equal((await request(blockURL, { headers, payload: { ip: "8.8.4.4", blocked: true } })).status, 204);
    assert.equal((await request(blockURL, { headers, payload: { ip: "8.8.4.4", blocked: false } })).status, 204);
    assert.deepEqual(blockActions, [["8.8.4.4", true], ["8.8.4.4", false]]);
    assert.deepEqual(closedSockets, ["8.8.4.4"]);

    const historyURL = "/admin/visitors/history/delete";
    for (const payload of [{}, { olderThan: "all" }, { olderThan: "3m", ip: "8.8.4.4" }]) {
        assert.equal((await request(historyURL, { headers, payload })).status, 400);
    }
    assert.equal((await request(historyURL, {
        headers: { ...headers, origin: "https://elsewhere.example" }, payload: { olderThan: "3m" },
    })).status, 403);
    const deleted = await request(historyURL, { headers, payload: { olderThan: "3m" } });
    assert.deepEqual(await deleted.json(), { deletedCount: 4 });
    assert.equal((await request(historyURL, { headers, payload: { ip: "::ffff:808:404" } })).status, 200);
    assert.deepEqual(deletions, [{ olderThan: "3m" }, { ip: "8.8.4.4" }]);
});

test("visitor telemetry derives coarse devices and keeps duration separate from visit totals", async (context) => {
    const visits = [], durations = [], totals = [];
    const mobileId = "399298DD-E3BC-497C-8A01-58216F3093B8";
    const request = await startAnalytics(context, {
        clientIp: (req) => getAnalyticsClientIp(req, true),
        store: { record(event) { totals.push(event); return true; } },
        visitors: {
            recordVisit(ip, attributes) {
                if (attributes.visitId && visits.some((visit) => visit.visitId === attributes.visitId)) return false;
                visits.push({ ip, ...attributes });
                return true;
            },
            recordDuration(...args) { durations.push(args); },
        },
    });
    const client = { "x-careertimeline-client-ip": "8.8.8.8" };
    const mobile = { ...client, "sec-ch-ua-mobile": "?1" };
    for (const headers of [
        { ...client, "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" },
        { ...mobile, "user-agent": "Mozilla/5.0 (Linux; Android 12; Tablet)" },
        { ...client, "user-agent": "Googlebot" },
    ]) {
        assert.equal((await request("/events", { payload: { type: "visit" }, headers })).status, 204);
    }
    const payload = { type: "visit", visitId: mobileId };
    assert.equal((await request("/events", { payload, headers: mobile })).status, 204);
    assert.equal((await request("/events", { payload, headers: mobile })).status, 204);
    assert.deepEqual(visits.map(({ device }) => device), ["desktop", "tablet", "unknown", "mobile"]);
    assert.equal(visits.at(-1).visitId, mobileId.toLowerCase());
    assert.deepEqual(totals, Array.from({ length: 4 }, () => ({ type: "visit" })));

    const duration = { type: "duration", visitId: mobileId, visibleSeconds: 42 };
    assert.equal((await request("/events", { payload: duration, headers: client })).status, 204);
    assert.equal((await request("/events", {
        payload: duration, headers: { ...client, origin: "https://elsewhere.example" },
    })).status, 403);
    assert.equal((await request("/events", { payload: duration })).status, 204);
    for (const patch of [{ visitId: mobileId + "\n" }, { visibleSeconds: 1.25 }, { visibleSeconds: 86401 }]) {
        assert.equal((await request("/events", { payload: { ...duration, ...patch }, headers: client })).status, 400);
    }
    assert.deepEqual(durations, [["8.8.8.8", mobileId.toLowerCase(), 42]]);
    assert.equal(totals.length, 4);
});

test("visitor durations only update recent matching visits and preserve a larger previous sample", async () => {
    const updates = [];
    const db = { collection: () => ({
        updateOne: async (...args) => { updates.push(args); return { upsertedCount: updates.length === 1 ? 1 : 0 }; },
    }) };
    const now = new Date("2026-05-31T16:23:45.123Z");
    const store = createAnalyticsVisitorStore(db, { now: () => now.getTime() });
    const ip = "8.8.4.4";
    const visitId = "399298dd-e3bc-497c-8a01-58216f3093b8";
    const key = ip + "/" + visitId;
    const arrival = { sourceDomain: "search.example", entryProject: "Shared Project (mobile)" };
    assert.equal(await store.recordVisit(ip, { visitId, device: "tablet", arrival }), true);
    assert.equal(await store.recordVisit(ip, { visitId, device: "tablet" }), false);
    assert.deepEqual(updates[0], [
        { _id: key }, { $setOnInsert: { ip, seenAt: now, location: null, device: "tablet", arrival } }, { upsert: true },
    ]);
    await store.recordDuration(ip, visitId, 12);
    assert.deepEqual(updates.at(-1), [
        { _id: key, ip, seenAt: { $gte: new Date("2026-05-30T16:23:45.123Z"), $lte: now } },
        [{ $set: { visibleSeconds: { $max: [
            "$visibleSeconds", { $min: [12, { $floor: { $divide: [{ $subtract: [now, "$seenAt"] }, 1000] } }] },
        ] } } }],
    ]);
});

test("visit arrivals keep only the source hostname and resolve share links against the gallery", async (context) => {
    const visits = [], years = [];
    const projects = [{ year: 2024, name: "Project & Demo" }, { year: 2025, name: "Project and Demo" }];
    const db = { collection: (name) => name === "projects" ? {
        find(query) {
            years.push(query.year);
            return { project: () => ({ toArray: async () => projects.filter(({ year }) => !query.year || year === query.year) }) };
        },
    } : { updateOne: async () => {} } };
    const request = await startAnalytics(context, {
        clientIp: () => "8.8.8.8",
        store: createAnalyticsStore(db),
        visitors: { async recordVisit(_ip, visit) { visits.push(visit.arrival); } },
    });
    for (const arrival of [
        { sourceDomain: "Search.Example.", project: "project-and-demo", year: 2024 },
        { project: "Project and Demo" },
        { sourceDomain: "https://search.example/path?q=private", project: "Missing" },
        {},
        undefined,
    ]) {
        assert.equal((await request("/events", { payload: { type: "visit", arrival } })).status, 204);
    }
    assert.deepEqual(years, [2024, undefined, undefined]);
    assert.deepEqual(visits, [
        { sourceDomain: "search.example", entryProject: "Project & Demo" },
        { sourceDomain: null, entryProject: "Project and Demo" },
        { sourceDomain: null, entryProject: null },
        { sourceDomain: null, entryProject: null },
        null,
    ]);
});

test("visitor rows read Source / Entry from the same latest visit selected by the period", async () => {
    const now = Date.UTC(2026, 5, 2);
    let query;
    const db = { collection: () => ({
        aggregate(pipeline) {
            query = pipeline;
            return { toArray: async () => [] };
        },
    }) };
    const store = createAnalyticsVisitorStore(db, { now: () => now });
    await store.list({ range: "24h", status: "all", search: "", page: 1 });
    assert.deepEqual(query[0].$match, { seenAt: { $gte: new Date("2026-06-01T00:00:00Z") } });
    assert.deepEqual(query[1].$sort, { seenAt: -1 });
    assert.deepEqual(query[2].$group.lastSeenAt, { $first: "$seenAt" });
    assert.deepEqual(query[2].$group.lastArrival, { $first: "$arrival" });
    assert.deepEqual(query[4].$group.lastArrival, { $max: "$lastArrival" });
    assert.deepEqual(query.at(-1).$facet.rows.at(-1).$project.lastArrival, { $ifNull: ["$lastArrival", null] });
});

test("IP history uses permanent indexes and precise older-than cutoffs", async () => {
    const indexes = [], inserted = [], deleted = [];
    const history = {
        createIndexes: async (definitions) => indexes.push(...definitions),
        insertOne: async (visit) => inserted.push(visit),
        deleteMany: async (filter) => { deleted.push(filter); return { deletedCount: 2 }; },
    };
    const db = { collection: (name) => name === "analyticsVisitorHistory" ? history : {} };
    const now = new Date("2026-05-31T16:23:45.123Z");
    const store = createAnalyticsVisitorStore(db, { now: () => now.getTime() });
    await store.ensureIndexes();
    assert.deepEqual(indexes, [{ key: { seenAt: -1 } }, { key: { ip: 1 } }]);
    await store.recordVisit("8.8.4.4");
    assert.deepEqual(inserted, [{ ip: "8.8.4.4", seenAt: now, location: null, device: "unknown" }]);

    for (const [olderThan, cutoff] of [
        ["1y", "2025-05-31"], ["3m", "2026-02-28"], ["1m", "2026-04-30"], ["2w", "2026-05-17"],
        ["1w", "2026-05-24"], ["3d", "2026-05-28"], ["1d", "2026-05-30"],
    ]) {
        const selection = parseVisitorHistoryDeletion({ olderThan });
        assert.equal(await store.deleteHistory(selection), 2);
        assert.deepEqual(deleted.at(-1), { seenAt: { $lt: new Date(cutoff + "T16:23:45.123Z") } });
    }
    await store.deleteHistory({ ip: "8.8.4.4" });
    assert.deepEqual(deleted.at(-1), { ip: "8.8.4.4" });
});
