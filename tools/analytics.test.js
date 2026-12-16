import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import express from "express";
import { getAnalyticsClientIp, normalizePublicIp } from "./analytics-client-ip.js";
import { createAnalyticsRouter } from "./analytics-router.js";
import { createAnalyticsOwnerIps } from "./analytics-owner-ips.js";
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
        store: {
            stats: (period, zone) => { assert.equal(period, "day"); reportZones.push(zone); return sample; },
            allTimeStats: async () => ({ visits: 16, projectViews: 23, projects: [{ name: "All-time project", views: 23 }] }),
        },
    });

    const anonymous = await request("/admin/session");
    assert.equal(anonymous.headers.get("cache-control"), "no-store");
    assert.deepEqual(await anonymous.json(), { authenticated: false, configured: true });
    assert.equal((await request("/admin/stats")).status, 401);

    const login = await request("/admin/login", { payload: { password: testPassword } });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /; Path=\/ws\/analytics;/);
    assert.match(cookie, /; Path=\/ws\/analytics\/admin;.*Expires=/);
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
    assert.equal((await request("/admin/stats?summary=invalid", { headers })).status, 400);
    assert.equal((await request("/admin/stats?timeZone=america/new_york", { headers })).status, 200);
    assert.deepEqual(reportZones, ["UTC", "America/New_York"]);
    assert.deepEqual(await (await request("/admin/stats?summary=all", { headers })).json(), {
        ...sample, projects: [{ name: "All-time project", views: 23 }], allTime: { visits: 16, projectViews: 23 },
    });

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

test("crawler exclusions filter reports, maps and history while retaining tracked visits", async (context) => {
    const target = "66.249.70.68";
    const otherIp = "9.169.121.184";
    const ownerIp = "1.1.1.1";
    const excludedIps = new Set([target]);
    const recordedVisits = [];
    const countedVisits = [];
    const request = await startAnalytics(context, {
        password: testPassword,
        clientIp: (req) => getAnalyticsClientIp(req, true),
        ownerIps: { async list() { return [ownerIp]; } },
        crawlerExclusions: {
            async get() {
                return {
                    entries: [{ target, kind: "known-crawler", excluded: excludedIps.has(target) }],
                    excludedIps: [...excludedIps],
                    classify(ip) { return ip === target ? "known-crawler" : null; },
                };
            },
            async setExcluded(value, excluded) {
                if (value !== target && value !== otherIp) return null;
                if (excluded) excludedIps.add(value); else excludedIps.delete(value);
                return value;
            },
        },
        store: {
            async record(event, ip) { countedVisits.push([event.type, ip]); return true; },
            async stats(_period, _zone, excluded) { return { excluded }; },
        },
        visitors: {
            async recordVisit(ip, details) { recordedVisits.push({ ip, ...details }); return new Date(details.seenAt); },
            async list(_filters, _current, excluded) {
                return { excluded, rows: excluded.includes(target) ? [] : [{ ip: target }] };
            },
            async mapIps(_filters, _current, excluded) { return { excluded }; },
            async history({ ip }) { return { ip }; },
            async historyOverview({ ip }) { return { ip }; },
        },
    });
    const settings = "/admin/crawler-exclusions";
    assert.equal((await request(settings)).status, 401);
    assert.equal((await request(settings, { payload: { target, excluded: false } })).status, 401);
    const login = await request("/admin/login", { payload: { password: testPassword } });
    const headers = { cookie: login.headers.get("set-cookie").split(";")[0] };
    const get = async (path) => (await request(path, { headers })).json();
    const save = (payload) => request(settings, { headers, payload });
    assert.equal((await get(settings)).entries[0].kind, "known-crawler");
    assert.equal((await save({ target, excluded: "false" })).status, 400);
    assert.equal((await save({ target: "9.0.0.0/8", excluded: true })).status, 400);
    assert.deepEqual(await get("/admin/stats"), { excluded: [ownerIp, target] });
    assert.deepEqual((await get("/admin/visitors")).excluded, [ownerIp, target]);
    assert.deepEqual((await get("/admin/visitors/map-ips?latitude=0&longitude=0")).excluded, [ownerIp, target]);
    for (const suffix of ["", "/overview"]) {
        assert.equal((await request(`/admin/visitors/history${suffix}?ip=${target}`, { headers })).status, 404);
    }

    assert.equal((await request("/events", {
        headers: { "x-careertimeline-client-ip": target }, payload: { type: "visit" },
    })).status, 204);
    assert.equal(recordedVisits[0].trafficClass, "known-crawler");
    assert.equal(recordedVisits[0].countingMode, "ip-interval");
    assert.deepEqual(countedVisits, [["visit", target]]);

    assert.deepEqual(await (await save({ target, excluded: false })).json(), { target });
    assert.deepEqual(await (await save({ target: otherIp, excluded: true })).json(), { target: otherIp });
    assert.deepEqual(await get("/admin/stats"), { excluded: [ownerIp, otherIp] });
    const restored = await get("/admin/visitors");
    assert.deepEqual(restored.excluded, [ownerIp, otherIp]);
    assert.deepEqual(restored.rows, [{ ip: target, trafficClass: "known-crawler" }]);
    assert.deepEqual(await get(`/admin/visitors/history?ip=${target}`), { ip: target });
});

test("saved owner IPs filter period and All reports, rankings and charts until removed", async (context) => {
    const currentIp = "1.1.1.1";
    const otherIp = "8.8.4.4";
    const saved = new Set([otherIp]);
    const request = await startAnalytics(context, {
        password: testPassword,
        clientIp: () => currentIp,
        ownerIps: {
            async list() { return [...saved]; },
            async setExcluded(ip, excluded) { if (excluded) saved.add(ip); else saved.delete(ip); },
        },
        store: {
            async stats(_period, _zone, ips) {
                return { series: [{ bucket: "2026-12-16T16:00:00Z" }], nextBucket: "2026-12-16T17:00:00Z",
                    excluded: ips, projects: ips };
            },
            async allTimeStats(ips) { return { excluded: ips, projects: ips }; },
            async chartStats(_period, _zone, ips) { return { excluded: ips }; },
        },
    });
    const login = await request("/admin/login", { payload: { password: testPassword } });
    const headers = { cookie: login.headers.get("set-cookie").split(";")[0] };
    async function checkReports(expected) {
        for (const summary of ["0", "all"]) {
            const response = await request("/admin/stats?period=hour&summary=" + summary, { headers });
            const data = await response.json();
            assert.deepEqual(data.excluded, expected);
            assert.deepEqual(data.projects, expected);
            assert.deepEqual(data.chart.excluded, expected);
            if (summary === "all") assert.deepEqual(data.allTime.excluded, expected);
        }
    }
    await checkReports([otherIp]);
    await request("/admin/owner-ips", { headers, payload: { current: true, excluded: true } });
    await checkReports([otherIp, currentIp]);
    await request("/admin/owner-ips", { headers, payload: { ip: otherIp, excluded: false } });
    await checkReports([currentIp]);
});

test("owner IPs and active admin sessions do not write visits, durations or project views", async (context) => {
    const ownIp = "8.8.4.4";
    const otherIp = "2001:4860:4860::8888";
    const adminIp = "1.1.1.1";
    const tracked = [];
    const savedIps = new Set([ownIp]);
    const request = await startAnalytics(context, {
        password: testPassword,
        clientIp: (req) => getAnalyticsClientIp(req, true),
        ownerIps: {
            async list() { return [...savedIps]; },
            async setExcluded(ip, excluded) { if (excluded) savedIps.add(ip); else savedIps.delete(ip); },
        },
        store: { record(event) { tracked.push(event.type); return true; } },
        visitors: {
            recordVisit(_ip, { seenAt }) { tracked.push("visitor"); return new Date(seenAt); },
            recordDuration() { tracked.push("duration"); },
            recordPageDuration() { tracked.push("page-duration"); },
            list(_filters, currentIp, excluded) { return { currentIp, excluded }; },
            mapIps(_filters, _currentIp, excluded) { return { excluded }; },
        },
    });
    const withIp = (ip) => ({ "x-careertimeline-client-ip": ip });
    const login = await request("/admin/login", { payload: { password: testPassword }, headers: withIp(adminIp) });
    const headers = { ...withIp(adminIp), cookie: login.headers.get("set-cookie").split(";")[0] };
    const settings = "/admin/owner-ips";
    assert.equal((await request(settings, { payload: { ip: otherIp, excluded: true } })).status, 401);
    assert.equal((await request(settings, { headers, payload: { ip: "127.0.0.1", excluded: true } })).status, 400);
    assert.equal((await request(settings, { headers, payload: { current: true, ip: otherIp, excluded: true } })).status, 400);
    assert.equal((await request(settings, {
        headers: { ...headers, origin: "https://elsewhere.example" }, payload: { current: true, excluded: true },
    })).status, 403);
    assert.deepEqual(await (await request(settings, { headers,
        payload: { ip: "2001:4860:4860:0:0:0:0:8888", excluded: true },
    })).json(), { ip: otherIp });

    const visitId = "399298dd-e3bc-497c-8a01-58216f3093b8";
    for (const address of [withIp(ownIp), withIp(otherIp), headers]) {
        for (const payload of [
            { type: "visit", visitId },
            { type: "project", name: "Example", year: 2026 },
            { type: "duration", visitId, visibleSeconds: 15 },
            { type: "page-duration", visitId, segment: 0, startedSeconds: 0, visibleSeconds: 15 },
        ]) {
            assert.equal((await request("/events", { payload, headers: address })).status, 204);
        }
    }
    assert.deepEqual(tracked, []);
    const list = await (await request("/admin/visitors", { headers })).json();
    assert.deepEqual(list, { currentIp: adminIp, excluded: [ownIp, otherIp, adminIp], ownerIps: [ownIp, otherIp] });
    const map = await (await request("/admin/visitors/map-ips?latitude=0&longitude=0", { headers })).json();
    assert.deepEqual(map.excluded, list.excluded);
    assert.equal((await request(`/admin/visitors/history?ip=${ownIp}`, { headers })).status, 404);
    assert.equal((await request(`/admin/visitors/history/overview?ip=${adminIp}`, { headers })).status, 404);

    assert.deepEqual(await (await request(settings, { headers, payload: { current: true, excluded: true } })).json(), { ip: adminIp });
    assert.equal((await request("/events", { headers: withIp(adminIp), payload: { type: "visit" } })).status, 204);
    assert.deepEqual(tracked, []);
    assert.equal((await request(settings, { headers, payload: { ip: ownIp, excluded: false } })).status, 200);
    assert.equal((await request("/events", { headers: withIp(ownIp), payload: { type: "visit" } })).status, 204);
    assert.deepEqual(tracked, ["visitor", "visit"]);

    assert.deepEqual(await (await request(settings, { headers, payload: { current: true, excluded: false } })).json(), { ip: adminIp });
    assert.deepEqual([...savedIps], [otherIp]);
    assert.equal((await request("/events", { headers, payload: { type: "visit" } })).status, 204);
    assert.deepEqual(tracked, ["visitor", "visit"]);
    assert.equal((await request("/events", { headers: withIp(adminIp), payload: { type: "visit" } })).status, 204);
    assert.deepEqual(tracked, ["visitor", "visit", "visitor", "visit"]);
});

test("owner IP settings come from one document and refresh after updates", async () => {
    const ids = [];
    const ips = ["8.8.4.4", "2001:4860:4860:0:0:0:0:8888", "127.0.0.1"];
    let now = 0;
    const settings = {
        async findOne(filter) { ids.push(filter._id); return { ips: ips.slice() }; },
        async updateOne(filter, update, options) {
            ids.push(filter._id);
            if (update.$setOnInsert) {
                assert.deepEqual(update.$setOnInsert, { ips: [] });
                assert.equal(options.upsert, true);
            }
            if (update.$addToSet && !ips.includes(update.$addToSet.ips)) ips.push(update.$addToSet.ips);
            if (update.$pull) {
                const kept = ips.filter((ip) => !update.$pull.ips.$in.includes(ip));
                ips.splice(0, ips.length, ...kept);
            }
        },
    };
    const owners = createAnalyticsOwnerIps({ collection(name) {
        assert.equal(name, "analyticsSettings");
        return settings;
    } }, { now: () => now });
    await owners.ensureDocument();
    assert.deepEqual(await owners.list(), ["2001:4860:4860::8888", "8.8.4.4"]);
    ips.push("1.1.1.1");
    assert.equal((await owners.list()).length, 2);
    now += 10_000;
    assert.equal((await owners.list()).length, 3);
    await owners.setExcluded("2001:4860:4860::8888", false);
    assert.deepEqual(await owners.list(), ["1.1.1.1", "8.8.4.4"]);
    await owners.setExcluded("9.9.9.9", true);
    assert.deepEqual(await owners.list(), ["1.1.1.1", "8.8.4.4", "9.9.9.9"]);
    assert(ids.every((id) => id === "ownerIps"));
});

test("analytics rejects cross-origin writes, limits login attempts, and sets Secure cookies for HTTPS", async (context) => {
    let now = Date.UTC(2026, 0, 1);
    const events = [];
    const request = await startAnalytics(context, {
        password: testPassword,
        now: () => now,
        clientIp: () => "8.8.8.8",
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
    assert.deepEqual(events, [{ type: "visit" }, { type: "project", year: 2026, name: "Missing", source: null }]);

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

test("analytics combines legacy counts with unique visits and project views in the selected interval", async () => {
    const updates = [];
    const queries = [];
    const project = { name: "Example", year: 2026 };
    const sources = [{ source: null, views: 1 }, { source: "hrjlhy.com", views: 1 }];
    const monday = new Date("2026-02-23T00:00:00.000Z");
    const db = { collection: (name) => name === "projects" ? {
        findOne: async (query) => query.name === project.name && query.year === project.year ? { _id: 1 } : null,
    } : {
        collectionName: name,
        updateOne: async (...args) => { updates.push(args); },
        aggregate: (pipeline) => {
            queries.push(pipeline);
            const unit = pipeline.find((stage) => stage.$facet).$facet.series[0].$group._id.interval.$dateTrunc.unit;
            const bucketStarts = unit === "week"
                ? Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2026, 1, 23 + 7 * (index - 11))))
                : Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2025, index + 3, 1)));
            return { toArray: async () => [{
                bucketStarts,
                series: [{ _id: monday, visits: 5, projectViews: 2 }],
                projects: [{ _id: project, views: 2, sources }],
            }] };
        },
    } };
    const store = createAnalyticsStore(db, "projects", () => Date.UTC(2026, 2, 1, 0, 15));

    const week = await store.stats("week");
    assert.equal(week.asOf, "2026-03-01T00:15:00.000Z");
    assert.equal(week.series.length, 12);
    assert.deepEqual(week.series[0], { bucket: "2025-12-08T00:00:00.000Z", visits: 0, projectViews: 0 });
    assert.deepEqual(week.series.at(-1), { bucket: monday.toISOString(), visits: 5, projectViews: 2 });
    assert.deepEqual(week.projects, [{ ...project, views: 2, sources }]);
    assert.equal(week.totalVisits, 5);
    assert.equal(week.totalProjectViews, 2);
    assert.deepEqual(queries[0][0].$match.bucket.$lt, new Date("2026-03-02T00:00:00.000Z"));
    const union = queries[0].find((stage) => stage.$unionWith).$unionWith;
    assert.equal(union.coll, "analyticsProjectViews");
    assert.deepEqual(union.pipeline.slice(0, 2), queries[0].slice(0, 2));
    assert.deepEqual(union.pipeline[2], { $sort: { bucket: 1, _id: 1 } });
    assert.deepEqual(union.pipeline[3].$group, {
        _id: {
            interval: { $dateTrunc: { date: "$bucket", unit: "week", timezone: "UTC", startOfWeek: "Monday" } },
            projectId: "$_id.projectId",
            ipHash: "$_id.ipHash",
        },
        firstView: { $first: "$$ROOT" },
    });
    assert.equal(union.pipeline.at(-1).$project.source, "$firstView.source");
    const { series, projects } = queries[0].find((stage) => stage.$facet).$facet;
    assert.deepEqual(series[0].$group, {
        _id: {
            interval: { $dateTrunc: { date: "$bucket", unit: "week", timezone: "UTC", startOfWeek: "Monday" } },
            type: "$_id.type",
            ipHash: { $ifNull: ["$_id.ipHash", null] },
        },
        count: { $sum: "$count" },
    });
    assert.deepEqual(series[1].$group, {
        _id: "$_id.interval",
        visits: { $sum: { $cond: [
            { $eq: ["$_id.type", "visit"] },
            { $cond: [{ $ne: ["$_id.ipHash", null] }, 1, "$count"] },
            0,
        ] } },
        projectViews: { $sum: { $cond: [{ $eq: ["$_id.type", "project"] }, "$count", 0] } },
    });
    assert.deepEqual(projects[1].$group._id.source, { $ifNull: ["$source", null] });
    assert.equal(projects.some((stage) => "$limit" in stage), false);

    const month = await store.stats("month");
    assert.equal(month.series.length, 12);
    assert.equal(month.series[0].bucket, "2025-04-01T00:00:00.000Z");
    assert.equal(month.series.at(-1).bucket, "2026-03-01T00:00:00.000Z");

    await store.stats("month", "America/New_York");
    assert.equal(queries[2].find((stage) => stage.$facet).$facet.series[0].$group._id.interval.$dateTrunc.timezone, "America/New_York");
    assert.equal(queries[2].at(-1).$set.bucketStarts.$map.in.$dateTrunc.date.$dateAdd.timezone, "America/New_York");

    for (const [period, timezone] of [["hour", "UTC"], ["day", "Asia/Kolkata"], ["week", "Asia/Kolkata"], ["month", "Asia/Kolkata"]]) {
        await store.stats(period, "Asia/Kolkata", [], { summaryOffset: 1 });
        const pipeline = queries.at(-1);
        const { series, projects } = pipeline.find((stage) => stage.$facet).$facet;
        const visitsInterval = series[0].$group._id.interval;
        const projectsInterval = pipeline.find((stage) => stage.$unionWith)
            .$unionWith.pipeline[3].$group._id.interval;
        const trunc = { date: "$bucket", unit: period, timezone };
        if (period === "week") trunc.startOfWeek = "Monday";
        assert.deepEqual(visitsInterval, { $dateTrunc: trunc });
        assert.deepEqual(projectsInterval, visitsInterval);
        const [rankInterval, selectedInterval] = projects[0].$match.$expr.$eq;
        assert.deepEqual(rankInterval, visitsInterval);
        const { $dateAdd } = selectedInterval.$dateTrunc.date;
        assert.equal($dateAdd.amount, -1);
        assert.equal($dateAdd.unit, period);
        assert.equal($dateAdd.timezone, timezone);
    }
    assert.deepEqual(updates, []);
});

test("site visits deduplicate reloads and retry the original minute after a counter write fails", async (context) => {
    let now = Date.UTC(2026, 2, 1, 0, 59, 50);
    let failFirstCounterWrite = true;
    const registrations = new Map();
    const counters = new Map();
    const db = { collection(name) {
        if (name === "analyticsVisitorHistory") return {
            async findOneAndUpdate({ _id }, { $setOnInsert }) {
                if (!registrations.has(_id)) registrations.set(_id, $setOnInsert);
                return registrations.get(_id);
            },
        };
        if (name === "analyticsHourly") return {
            async updateOne({ _id }, { $setOnInsert }, options) {
                assert.equal(_id.type, "visit");
                assert.match(_id.ipHash, /^[a-f\d]{64}$/);
                assert.deepEqual($setOnInsert, { bucket: _id.bucket, count: 1 });
                assert.deepEqual(options, { upsert: true, maxTimeMS: 3000 });
                if (failFirstCounterWrite) {
                    failFirstCounterWrite = false;
                    throw new Error("Counter temporarily unavailable");
                }
                const key = JSON.stringify(_id);
                if (counters.has(key)) throw Object.assign(new Error("Duplicate minute"), { code: 11000 });
                counters.set(key, $setOnInsert);
            },
        };
        return {};
    } };
    const request = await startAnalytics(context, {
        now: () => now,
        clientIp: (req) => getAnalyticsClientIp(req, true),
        store: createAnalyticsStore(db, "projects", () => now),
        visitors: createAnalyticsVisitorStore(db),
    });
    const load = async (id, ip = "8.8.8.8") => (await request("/events", {
        payload: { type: "visit", visitId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}` },
        headers: { "x-careertimeline-client-ip": ip },
    })).status;

    assert.equal(await load(1), 503);
    assert.equal(registrations.size, 1);
    assert.equal(counters.size, 0);
    now += 10_000;
    assert.equal(await load(1, "::ffff:808:808"), 204);
    assert.deepEqual([...counters.values()], [{ bucket: new Date("2026-03-01T00:59:00.000Z"), count: 1 }]);

    for (let id = 2; id <= 11; id++) assert.equal(await load(id), 204);
    assert.equal(registrations.size, 11);
    assert.equal(counters.size, 2);
    assert.equal(await load(12, "1.1.1.1"), 204);
    assert.equal(await load(13, "127.0.0.1"), 204);
    assert.equal(registrations.size, 12);
    registrations.set("8.8.8.8/00000000-0000-4000-8000-000000000014", { seenAt: new Date(now - 3600_000) });
    assert.equal(await load(14), 204);
    assert.deepEqual([...counters.values()], [
        { bucket: new Date("2026-03-01T00:59:00.000Z"), count: 1 },
        { bucket: new Date("2026-03-01T01:00:00.000Z"), count: 1 },
        { bucket: new Date("2026-03-01T01:00:00.000Z"), count: 1 },
    ]);
});

test("project views retain the first source per minute and record repeat opens in later hours", async (context) => {
    let now = Date.UTC(2026, 2, 1, 0, 15, 5);
    const saved = new Map();
    const projects = new Map([["Example", 1], ["Other project", 2]]);
    const store = createAnalyticsStore({ collection(name) {
        if (name === "projects") return {
            async findOne({ name, year }) {
                return year === 2026 && projects.has(name) ? { _id: projects.get(name) } : null;
            },
        };
        if (name === "analyticsHourly") return {
            async updateOne() { assert.fail("Project views must only be stored as first views."); },
        };
        assert.equal(name, "analyticsProjectViews");
        return {
            async updateOne({ _id }, { $setOnInsert }, { upsert }) {
                assert.equal(upsert, true);
                assert.match(_id.ipHash, /^[a-f\d]{64}$/);
                assert.deepEqual(_id.bucket, $setOnInsert.bucket);
                const key = JSON.stringify(_id);
                if (saved.has(key)) throw Object.assign(new Error("Duplicate first view"), { code: 11000 });
                saved.set(key, $setOnInsert);
            },
        };
    } }, "projects", () => now);
    const request = await startAnalytics(context, { store, clientIp: (req) => getAnalyticsClientIp(req, true) });
    const view = async (ip, name = "Example", source) => (await request("/events", {
        payload: { type: "project", name, year: 2026, source },
        headers: { "x-careertimeline-client-ip": ip },
    })).status;

    assert.deepEqual(await Promise.all([
        view("8.8.8.8", "Example", " HRJLHY.com "),
        view("::ffff:808:808", "Example", "hrjlhy.com"),
    ]), [204, 204]);
    now += 30_000;
    assert.equal(await view("8.8.8.8", "Example", "google.com"), 204);
    assert.deepEqual([...saved.values()], [
        { name: "Example", year: 2026, bucket: new Date("2026-03-01T00:15:00.000Z"), source: "hrjlhy.com" },
    ]);

    now += 3_600_000;
    assert.equal(await view("8.8.8.8", "Example", "google.com"), 204);
    assert.deepEqual([...saved.values()].at(-1),
        { name: "Example", year: 2026, bucket: new Date("2026-03-01T01:15:00.000Z"), source: "google.com" });

    assert.equal(await view("8.8.8.8", "Other project", "resume"), 204);
    assert.equal(await view("1.1.1.1", "Example", "GOOGLE.COM"), 204);
    assert.equal(await view("9.9.9.9", "Example", "https://google.com/private"), 204);
    assert.equal(await view("127.0.0.1"), 204);
    assert.equal(await view("8.8.8.8", "Missing"), 404);
    assert.deepEqual([...saved.values()].slice(2), [
        { name: "Other project", year: 2026, bucket: new Date("2026-03-01T01:15:00.000Z"), source: "resume" },
        { name: "Example", year: 2026, bucket: new Date("2026-03-01T01:15:00.000Z"), source: "google.com" },
        { name: "Example", year: 2026, bucket: new Date("2026-03-01T01:15:00.000Z"), source: null },
    ]);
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

test("visitor records, history, and block actions are restricted to the admin", async (context) => {
    const visits = [], blockActions = [], closedSockets = [], deletions = [];
    const clientIp = (req) => getAnalyticsClientIp(req, true);
    const client = { "x-careertimeline-client-ip": "8.8.8.8" };
    const request = await startAnalytics(context, {
        password: testPassword,
        clientIp,
        onIpBlocked: (ip) => closedSockets.push(ip),
        store: { record: async () => true },
        visitors: {
            async recordVisit(ip, { seenAt }) { visits.push(ip); return new Date(seenAt); },
            async list(filters) { return { filters }; },
            async history(filters) { return { filters }; },
            async historyOverview(filters) { return { filters }; },
            async mapIps(filters) { return { filters }; },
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
    const historyPath = "/admin/visitors/history";
    const mapPath = "/admin/visitors/map-ips";
    assert.equal((await request(`${mapPath}?latitude=47.61&longitude=-122.33`)).status, 401);
    assert.equal((await request(`${historyPath}?ip=8.8.4.4`)).status, 401);
    assert.equal((await request(`${historyPath}/overview?ip=8.8.4.4`)).status, 401);
    assert.equal((await request("/admin/visitors/history/delete", { payload: { olderThan: "3m" } })).status, 401);
    const login = await request("/admin/login", { headers: client, payload: { password: testPassword } });
    const headers = { ...client, cookie: login.headers.get("set-cookie").split(";")[0] };
    const response = await request("/admin/visitors?range=all&status=blocked&search=Seattle&page=2", { headers });
    assert.deepEqual(await response.json(), {
        filters: { range: "all", status: "blocked", search: "Seattle", page: 2 },
        currentIp: "8.8.8.8",
    });
    assert.equal((await request("/admin/visitors?status=all&status=blocked", { headers })).status, 400);
    const sorted = await request("/admin/visitors?sort=lastSeen&direction=asc", { headers });
    assert.deepEqual((await sorted.json()).filters, {
        range: "30d", status: "all", search: "", page: 1, sort: "lastSeen", direction: "asc",
    });
    for (const query of ["sort=actions&direction=asc", "sort=ip", "direction=desc", "sort=ip&direction=other",
        "sort=ip&sort=source&direction=asc"]) {
        assert.equal((await request(`/admin/visitors?${query}`, { headers })).status, 400);
    }
    const mapIps = await request(`${mapPath}?latitude=47.61&longitude=-122.33&range=7d&status=allowed&search=Seattle&page=2`, { headers });
    assert.deepEqual(await mapIps.json(), { filters: {
        latitude: 47.61, longitude: -122.33, range: "7d", status: "allowed", search: "Seattle", page: 2,
    } });
    for (const query of ["latitude=&longitude=0", "latitude=91&longitude=0", "latitude=0&longitude=-181",
        "latitude=0&latitude=1&longitude=0", "latitude=0&longitude=0&page=0"]) {
        assert.equal((await request(`${mapPath}?${query}`, { headers })).status, 400);
    }
    const details = await request(`${historyPath}?ip=::ffff:808:404&range=24h&page=2`, { headers });
    assert.deepEqual(await details.json(), { filters: { ip: "8.8.4.4", range: "24h", page: 2 } });
    const overview = await request(`${historyPath}/overview?ip=::ffff:808:404&range=24h`, { headers });
    assert.deepEqual(await overview.json(), { filters: { ip: "8.8.4.4", range: "24h", page: 1 } });
    const bucket = "2026-06-01T12:15:00.000Z";
    const bucketDetails = await request(`${historyPath}?ip=8.8.4.4&bucket=${bucket}&minutes=15`, { headers });
    assert.deepEqual(await bucketDetails.json(), {
        filters: { ip: "8.8.4.4", range: "30d", page: 1, bucketStart: bucket, intervalMinutes: 15 },
    });
    for (const query of [
        "ip=127.0.0.1", "ip=8.8.4.4&ip=1.1.1.1", "ip=8.8.4.4&range=day", "ip=8.8.4.4&page=0",
        "ip=8.8.4.4&bucket=no&minutes=15", `ip=8.8.4.4&bucket=${bucket}`, `ip=8.8.4.4&bucket=${bucket}&minutes=0`,
    ]) {
        assert.equal((await request(`${historyPath}?${query}`, { headers })).status, 400);
    }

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
    const visits = [], durations = [], pageDurations = [], totals = [];
    const mobileId = "399298DD-E3BC-497C-8A01-58216F3093B8";
    const request = await startAnalytics(context, {
        clientIp: (req) => getAnalyticsClientIp(req, true),
        store: { record(event) { totals.push(event); return true; } },
        visitors: {
            recordVisit(ip, attributes) {
                const previous = attributes.visitId && visits.find((visit) => visit.visitId === attributes.visitId);
                if (previous) return new Date(previous.seenAt);
                visits.push({ ip, ...attributes });
                return new Date(attributes.seenAt);
            },
            recordDuration(...args) { durations.push(args); },
            recordPageDuration(...args) { pageDurations.push(args); },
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
    assert.deepEqual(totals, Array.from({ length: 5 }, () => ({ type: "visit" })));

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

    const homepage = { type: "page-duration", visitId: mobileId, segment: 0, startedSeconds: 0, visibleSeconds: 0 };
    const menu = { ...homepage, segment: 1, startedSeconds: 3, visibleSeconds: 4, year: 2026 };
    const preview = { ...homepage, segment: 2, startedSeconds: 7, visibleSeconds: 6, name: "Example", year: 2026 };
    for (const event of [homepage, menu, preview]) {
        assert.equal((await request("/events", { payload: event, headers: client })).status, 204);
    }
    for (const patch of [{ segment: -1 }, { segment: 128 }, { startedSeconds: 1.5 }, { visibleSeconds: -1 },
        { startedSeconds: 86401 }, { name: "Example" }, { year: 0 }, { year: "2026" }, { name: " ", year: 2026 }]) {
        assert.equal((await request("/events", { payload: { ...homepage, ...patch }, headers: client })).status, 400);
    }
    assert.deepEqual(pageDurations, [homepage, menu, preview]
        .map((event) => ["8.8.8.8", { ...event, visitId: mobileId.toLowerCase() }]));
    assert.equal(totals.length, 5);
});

test("visitor durations only update recent matching visits and preserve a larger previous sample", async () => {
    const updates = [], registrations = [], reads = [];
    const now = new Date("2026-05-31T16:23:45.123Z");
    const db = { collection: () => ({
        async findOneAndUpdate(...args) {
            registrations.push(args);
            if (registrations.length === 2) throw Object.assign(new Error("Duplicate visit"), { code: 11000 });
            return { seenAt: now };
        },
        async findOne(...args) { reads.push(args); return { seenAt: now }; },
        async updateOne(...args) { updates.push(args); },
    }) };
    const store = createAnalyticsVisitorStore(db, { now: () => now.getTime() });
    const ip = "8.8.4.4";
    const visitId = "399298dd-e3bc-497c-8a01-58216f3093b8";
    const key = ip + "/" + visitId;
    const arrival = { sourceDomain: "search.example", entryProject: "Shared Project (mobile)" };
    assert.deepEqual(await store.recordVisit(ip, { visitId, device: "tablet", arrival }), now);
    assert.deepEqual(await store.recordVisit(ip, { visitId, seenAt: now.getTime() + 60_000 }), now);
    const readOptions = { projection: { _id: 0, seenAt: 1 }, maxTimeMS: 3000 };
    assert.deepEqual(registrations[0], [
        { _id: key }, { $setOnInsert: { ip, seenAt: now, location: null, device: "tablet", arrival } },
        { ...readOptions, upsert: true, returnDocument: "after" },
    ]);
    assert.deepEqual(reads, [[{ _id: key }, readOptions]]);
    await store.recordDuration(ip, visitId, 12);
    assert.deepEqual(updates.at(-1), [
        { _id: key, ip, seenAt: { $gte: new Date("2026-05-30T16:23:45.123Z"), $lte: now } },
        [{ $set: { visibleSeconds: { $max: [
            "$visibleSeconds", { $min: [12, { $floor: { $divide: [{ $subtract: [now, "$seenAt"] }, 1000] } }] },
        ] } } }],
    ]);
});

test("page timings atomically update only their segment through the age-bound duration", async () => {
    const calls = [];
    const db = { collection: () => ({ updateOne: async (...args) => { calls.push(args); } }) };
    const now = new Date("2026-05-31T16:23:45.123Z");
    const store = createAnalyticsVisitorStore(db, { now: () => now.getTime() });
    const ip = "8.8.4.4";
    const visitId = "399298dd-e3bc-497c-8a01-58216f3093b8";
    const page = { segment: 2, startedSeconds: 12, name: "$example", year: 2026 };
    await store.recordPageDuration(ip, { ...page, visitId, visibleSeconds: 18 });
    const [filter, update, options] = calls[0];
    assert.deepEqual(filter, { _id: `${ip}/${visitId}`, ip,
        seenAt: { $gte: new Date("2026-05-30T16:23:45.123Z"), $lte: now } });
    assert.equal(options?.upsert, undefined);
    const { vars, in: expression } = update[0].$set.pageSegments.$let;
    assert.deepEqual(vars.entries, { $ifNull: ["$pageSegments", []] });
    const [existing, replace, append] = expression.$cond;
    assert.deepEqual(existing, { $in: [2, "$$entries.segment"] });
    assert.deepEqual(replace.$map.in.$cond, [
        { $eq: ["$$entry.segment", 2] },
        { $mergeObjects: ["$$entry", { visibleSeconds: { $max: ["$$entry.visibleSeconds", {
            $max: [0, { $min: [18, { $subtract: ["$$visitAge", "$$entry.startedSeconds"] }] }],
        }] } }] },
        "$$entry",
    ]);
    assert.deepEqual(append.$cond[1].$concatArrays[1][0].$mergeObjects[0], { $literal: page });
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
        visitors: { async recordVisit(_ip, visit) { visits.push(visit.arrival); return new Date(visit.seenAt); } },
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

test("map points group by coordinates and find IPs in the filtered table's page order", async () => {
    const queries = [];
    const rows = [{ ip: "8.8.4.4", tablePage: 2 }];
    const db = { collection: () => ({
        aggregate(pipeline) {
            queries.push(pipeline);
            return { toArray: async () => [{ rows, totals: [{ count: 32 }] }] };
        },
    }) };
    const store = createAnalyticsVisitorStore(db, { now: () => Date.UTC(2026, 5, 2) });
    const filters = { range: "7d", status: "allowed", search: "Seattle", page: 2 };
    const excluded = ["1.1.1.1", "9.9.9.9"];
    await store.list(filters, "1.1.1.1", excluded);
    assert.deepEqual(await store.mapIps({ ...filters, latitude: 47.61, longitude: -122.33 }, "1.1.1.1", excluded),
        { rows, total: 32, pageSize: 30 });
    const table = queries[0].at(-1).$facet;
    assert.deepEqual(queries[0][0].$match.ip, { $nin: excluded });
    assert.deepEqual(table.places[1].$group._id, { latitude: "$location.latitude", longitude: "$location.longitude" });
    assert.deepEqual(queries[1].slice(0, -4), queries[0].slice(0, -1));
    const [, rank, location, result] = queries[1].slice(-4);
    assert.deepEqual(rank.$setWindowFields.sortBy, table.rows[0].$sort);
    assert.deepEqual(location.$match, { visits: { $gt: 0 }, "location.latitude": 47.61, "location.longitude": -122.33 });
    assert.deepEqual(result.$facet.rows[1], { $skip: 30 });
});

test("visitor sort keys apply before paging and agree with map row ranks", async () => {
    const queries = [];
    const db = { collection: () => ({
        aggregate(pipeline, options) {
            queries.push({ pipeline, options });
            return { toArray: async () => [] };
        },
    }) };
    const store = createAnalyticsVisitorStore(db);
    const sorts = [
        ["ip", "desc", { sortValue: -1, _id: 1 }, "simple"],
        ["location", "asc", { sortValue: 1, _id: 1 }, "en"],
        ["visits", "asc", { visits: 1, lastSeenAt: -1, _id: 1 }],
        ["devices", "desc", { sortValue: -1, _id: 1 }, "en"],
        ["activeTime", "desc", { missing: 1, activeSeconds: -1, _id: 1 }],
        ["lastSeen", "asc", { missing: 1, lastSeenAt: 1, _id: 1 }],
        ["source", "desc", { sortValue: -1, entryOrder: -1, _id: 1 }, "en"],
        ["access", "asc", { sortValue: 1, _id: 1 }, "en"],
    ];
    for (const [sort, direction, order, locale] of sorts) {
        const filters = { range: "30d", status: "all", search: "", page: 2, sort, direction };
        await store.list(filters, "8.8.4.4");
        await store.mapIps({ ...filters, latitude: 47.61, longitude: -122.33 }, "8.8.4.4");
        const [table, map] = queries.splice(0);
        const rows = table.pipeline.at(-1).$facet.rows;
        assert.deepEqual(rows.slice(-4, -1), [{ $sort: order }, { $skip: 15 }, { $limit: 15 }]);
        assert.deepEqual(map.pipeline.at(-3).$setWindowFields.sortBy, order);
        assert.equal(table.options.collation?.locale, locale);
        assert.deepEqual(map.options.collation, table.options.collation);
        if (sort === "access") assert.match(JSON.stringify(rows[0]), /8\.8\.4\.4/);
    }
});

test("visitor charts rank and count the filtered IPs before table pagination", async () => {
    const charts = {
        visits: [{ ip: "8.8.4.4", visits: 12 }],
        devices: [{ device: "mobile", ips: 3 }],
        activeTime: [{ ip: "8.8.4.4", activeSeconds: 56 }],
    };
    let query;
    const store = createAnalyticsVisitorStore({
        collection: () => ({
            aggregate(pipeline) {
                query = pipeline;
                return { toArray: async () => [charts] };
            },
        }),
    });
    const response = await store.list({ range: "7d", status: "allowed", search: "Seattle", page: 2 }, null, ["8.8.8.8"]);
    assert.deepEqual(response.rows, []);
    assert.deepEqual(response.charts, charts);
    assert.deepEqual(query[0].$match.ip, { $nin: ["8.8.8.8"] });
    assert.deepEqual(query.at(-3), { $match: { blocked: false } });
    assert.match(query.at(-2).$match.$or[1]["location.city"].source, /Seattle/);
    const { visits, devices, activeTime } = query.at(-1).$facet;
    assert.deepEqual(visits.slice(0, 3), [
        { $match: { visits: { $gt: 0 } } }, { $sort: { visits: -1, _id: 1 } }, { $limit: 5 },
    ]);
    assert.deepEqual(devices[1].$group, { _id: "$devices", ips: { $sum: 1 } });
    assert.deepEqual(activeTime.slice(0, 3), [
        { $match: { timedVisits: { $gt: 0 } } }, { $sort: { activeSeconds: -1, _id: 1 } }, { $limit: 5 },
    ]);
});

test("visit history pages are scoped to one public IP and use consistent time order for legacy and new records", async () => {
    let query;
    const old = { seenAt: new Date("2026-06-01T01:00:00Z"), visibleSeconds: null, arrival: null, pageSegments: [] };
    const recent = { seenAt: new Date("2026-06-01T02:00:00Z"), visibleSeconds: 14, pageSegments: [
        { segment: 1, name: "Example", year: 2026, startedSeconds: 10, visibleSeconds: 4 },
        { segment: 0, startedSeconds: 0, visibleSeconds: 10 },
    ] };
    const db = { collection: () => ({
        aggregate(pipeline) {
            query = pipeline;
            return { toArray: async () => [{ rows: [recent, old], totals: [{ count: 102, maxVisibleSeconds: 38 }] }] };
        },
    }) };
    const store = createAnalyticsVisitorStore(db, { now: () => Date.UTC(2026, 5, 2) });
    const result = await store.history({ ip: "8.8.4.4", range: "24h", page: 2 });
    assert.deepEqual(query[0].$match, { ip: "8.8.4.4", seenAt: { $gte: new Date("2026-06-01T00:00:00Z") } });
    assert.deepEqual(query[1].$sort, { seenAt: -1, _id: -1 });
    const [skip, limit, row] = query[2].$facet.rows;
    assert.deepEqual([skip, limit], [{ $skip: 100 }, { $limit: 100 }]);
    assert.deepEqual(row.$project.pageSegments, { $ifNull: ["$pageSegments", []] });
    assert.deepEqual(row.$project.arrival, { $ifNull: ["$arrival", null] });
    assert.deepEqual(result, { visits: [old, recent], total: 102, pageSize: 100, maxVisibleSeconds: 38 });
    assert.deepEqual(result.visits[1].pageSegments.map(({ segment }) => segment), [0, 1]);
});

test("visitor history groups entry totals by measured time and selects details inside both the bucket and the period", async () => {
    const queries = [];
    const first = new Date("2026-06-01T00:13:00Z");
    const last = new Date("2026-06-01T10:30:00Z");
    const buckets = [
        { start: new Date("2026-06-01T00:00:00Z"), count: 2 },
        { start: last, count: 4 },
    ];
    const entries = [
        { entryKnown: true, entryProject: null, visits: 4, timedVisits: 3, activeSeconds: 56 },
        { entryKnown: false, entryProject: null, visits: 2, timedVisits: 0, activeSeconds: null },
    ];
    const db = { collection: () => ({
        findOne(_match, { sort }) { return { seenAt: sort.seenAt === 1 ? first : last }; },
        aggregate(pipeline) {
            queries.push(pipeline);
            return { toArray: async () => queries.length === 1 ? [{ buckets, entries }]
                : [{ totals: [{ count: 2, maxVisibleSeconds: 23 }] }] };
        },
    }) };
    const store = createAnalyticsVisitorStore(db, { now: () => Date.UTC(2026, 5, 2, 0, 12) });
    const filters = { ip: "8.8.4.4", range: "24h", page: 1 };
    assert.deepEqual(await store.historyOverview(filters), { intervalMinutes: 15, buckets, entries });
    const grouped = queries[0][1].$facet;
    assert.deepEqual(grouped.buckets[0].$group._id, { $dateTrunc: { date: "$seenAt", unit: "minute", binSize: 15 } });
    assert.deepEqual(grouped.entries[0].$group._id, {
        known: { $ne: [{ $type: "$arrival.entryProject" }, "missing"] },
        project: { $ifNull: ["$arrival.entryProject", null] },
    });
    assert.deepEqual(grouped.entries[0].$group.activeSeconds, { $sum: "$visibleSeconds" });
    const detail = await store.history({ ...filters, bucketStart: buckets[0].start, intervalMinutes: 15 });
    assert.deepEqual(queries[1][0].$match, { ip: "8.8.4.4", seenAt: {
        $gte: new Date("2026-06-01T00:12:00Z"), $lt: new Date("2026-06-01T00:15:00Z"),
    } });
    assert.deepEqual(detail, { visits: [], total: 2, pageSize: 100, maxVisibleSeconds: 23 });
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
    assert.deepEqual(indexes, [{ key: { seenAt: -1 } }, { key: { ip: 1, seenAt: -1, _id: -1 } }]);
    assert.deepEqual(await store.recordVisit("8.8.4.4"), now);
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
