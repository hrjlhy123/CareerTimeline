import { createHash } from "node:crypto";
import { findProjectIndexFromLink } from "./project-preview.js";

const PERIODS = new Map([
    ["hour", 24],
    ["day", 30],
    ["week", 12],
    ["month", 12],
]);
const RETENTION_SECONDS = 400 * 24 * 60 * 60;
const QUERY_TIMEOUT = 3000;
const ALL_TIME_START = new Date("2026-12-04T13:00:00.000Z"); // 08:00 in America/New_York
const CHART_STEPS = {
    hour: { unit: "minute", size: 5 },
    day: { unit: "minute", size: 60 },
    week: { unit: "day", size: 1 },
    month: { unit: "day", size: 1 },
};

function startOfBucket(timestamp, period) {
    const date = new Date(timestamp);
    date.setUTCMinutes(0, 0, 0);
    if (period !== "hour") date.setUTCHours(0);
    if (period === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    if (period === "month") date.setUTCDate(1);
    return date;
}

function offsetBucket(date, period, amount) {
    const result = new Date(date);
    if (period === "month") result.setUTCMonth(result.getUTCMonth() + amount);
    else if (period === "hour") result.setUTCHours(result.getUTCHours() + amount);
    else result.setUTCDate(result.getUTCDate() + amount * (period === "week" ? 7 : 1));
    return result;
}

export function isAnalyticsPeriod(period) {
    return PERIODS.has(period);
}

export function normalizeAnalyticsTimeZone(zone) {
    if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9/_+-]{0,63}$/.test(zone)) return null;
    try {
        return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
    } catch {
        return null;
    }
}

function hashIp(ip) {
    return createHash("sha256").update(ip).digest("hex");
}

async function recordOnce(collection, key, fields) {
    try {
        await collection.updateOne({ _id: key }, { $setOnInsert: fields }, { upsert: true, maxTimeMS: QUERY_TIMEOUT });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
}

function reportSources(window, historyWindow, excludedIps) {
    const exclude = excludedIps.length ? [
        { $match: { "_id.ipHash": { $nin: excludedIps.map(hashIp) } } },
    ] : [];
    const matches = [...window, ...exclude];
    // Correct legacy hourly counts using retained IP history. New records are filtered by hash.
    const legacyAdjustment = excludedIps.length ? [
        { $unionWith: {
            coll: "analyticsVisitorHistory",
            pipeline: [
                { $match: { ip: { $in: excludedIps }, seenAt: historyWindow, countingMode: { $ne: "ip-interval" } } },
                { $group: {
                    _id: { $dateTrunc: { date: "$seenAt", unit: "hour", timezone: "UTC" } },
                    count: { $sum: -1 },
                } },
                { $project: { _id: { bucket: "$_id", type: { $literal: "visit" } }, bucket: "$_id", count: 1 } },
                ...window,
            ],
        } },
        { $group: {
            _id: "$_id", bucket: { $first: "$bucket" }, count: { $sum: "$count" }, source: { $first: "$source" },
        } },
        { $set: { count: { $max: [0, "$count"] } } },
    ] : [];
    return { counters: [...matches, ...legacyAdjustment], projectViews: matches };
}

function projectViewsUnion(collection, matches, interval) {
    return { $unionWith: {
        coll: collection,
        pipeline: [
            ...matches,
            { $sort: { bucket: 1, _id: 1 } },
            { $group: {
                _id: { interval, projectId: "$_id.projectId", ipHash: "$_id.ipHash" },
                firstView: { $first: "$$ROOT" },
            } },
            { $project: {
                _id: { type: { $literal: "project" }, name: "$firstView.name", year: "$firstView.year" },
                count: { $literal: 1 }, bucket: "$_id.interval", source: "$firstView.source",
            } },
        ],
    } };
}

function activityCounts(interval) {
    return [
        { $group: {
            _id: { interval, type: "$_id.type", ipHash: { $ifNull: ["$_id.ipHash", null] } },
            count: { $sum: "$count" },
        } },
        { $group: {
            _id: "$_id.interval",
            visits: { $sum: { $cond: [
                { $eq: ["$_id.type", "visit"] },
                { $cond: [{ $ne: ["$_id.ipHash", null] }, 1, "$count"] },
                0,
            ] } },
            projectViews: { $sum: { $cond: [{ $eq: ["$_id.type", "project"] }, "$count", 0] } },
        } },
    ];
}

function projectRanking(scope) {
    return [
        { $match: { "_id.type": "project", ...scope } },
        { $group: {
            _id: { name: "$_id.name", year: "$_id.year", source: { $ifNull: ["$source", null] } },
            views: { $sum: "$count" },
        } },
        { $sort: { views: -1, "_id.source": 1 } },
        { $group: {
            _id: { name: "$_id.name", year: "$_id.year" },
            views: { $sum: "$views" },
            sources: { $push: { source: "$_id.source", views: "$views" } },
        } },
        { $sort: { views: -1, "_id.name": 1, "_id.year": -1 } },
    ];
}

function serializeRanking(entries = []) {
    return entries.map(({ _id, views, sources }) => ({ ..._id, views, sources }));
}

function serializeActivity(entries) {
    return entries.map(({ _id, visits, projectViews }) => ({ bucket: _id.toISOString(), visits, projectViews }));
}

export function createAnalyticsStore(db, projectCollection = "projects", now = Date.now) {
    const counters = db.collection("analyticsHourly");
    const projectViews = db.collection("analyticsProjectViews");
    const projects = db.collection(projectCollection);

    return {
        ensureIndexes() {
            return Promise.all([
                counters.createIndex({ bucket: 1 }, { expireAfterSeconds: RETENTION_SECONDS }),
                projectViews.createIndex({ bucket: 1 }),
            ]);
        },

        async resolveEntryProject({ project, year }) {
            const matches = await projects.find(year === null ? {} : { year }, { maxTimeMS: QUERY_TIMEOUT })
                .project({ _id: 0, name: 1, year: 1 }).toArray();
            // Share links without a year use the newest match, in gallery order.
            const ordered = matches.reverse().sort((first, second) => Number(second.year) - Number(first.year));
            return ordered[findProjectIndexFromLink(ordered, project)]?.name ?? null;
        },

        async record(event, ip = null, seenAt = now()) {
            // Keep minute precision for report boundaries in time zones with fractional-hour offsets.
            const bucket = new Date(seenAt);
            bucket.setUTCSeconds(0, 0);
            const ipHash = ip ? hashIp(ip) : null;
            if (event.type === "project") {
                const project = await projects.findOne({ year: event.year, name: event.name }, {
                    projection: { _id: 1 }, maxTimeMS: QUERY_TIMEOUT,
                });
                if (!project) return false;
                if (ipHash) {
                    await recordOnce(projectViews, { projectId: project._id, ipHash, bucket }, {
                        bucket, year: event.year, name: event.name, source: event.source ?? null,
                    });
                }
            } else if (ipHash) {
                await recordOnce(counters, { bucket, type: event.type, ipHash }, { bucket, count: 1 });
            }
            return true;
        },

        async allTimeStats(excludedCrawlerIps = []) {
            const historyWindow = { $gte: ALL_TIME_START, $lte: new Date(now()) };
            const sources = reportSources([{ $match: { bucket: historyWindow } }], historyWindow, excludedCrawlerIps);
            const [data] = await counters.aggregate([
                ...sources.counters,
                projectViewsUnion(projectViews.collectionName, sources.projectViews, null),
                { $facet: { totals: activityCounts(null), projects: projectRanking() } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();
            const counts = data?.totals[0];
            return {
                start: ALL_TIME_START.toISOString(),
                visits: counts?.visits ?? 0,
                projectViews: counts?.projectViews ?? 0,
                projects: serializeRanking(data?.projects),
            };
        },

        async chartStats(period, timeZone, excludedIps, { start, end, asOf }) {
            const until = new Date(asOf);
            const stop = new Date(end);
            if (!start) {
                const timezone = period === "hour" ? "UTC" : timeZone;
                const trunc = { date: "$bucket", unit: period, timezone };
                if (period === "week") trunc.startOfWeek = "Monday";
                // Display the first partial day, week or month at the cutoff itself.
                const interval = { $max: [ALL_TIME_START, { $dateTrunc: trunc }] };
                const window = { $gte: ALL_TIME_START, $lte: until };
                const sources = reportSources([{ $match: { bucket: window } }], window, excludedIps);
                const rows = await counters.aggregate([
                    ...sources.counters,
                    projectViewsUnion(projectViews.collectionName, sources.projectViews, interval),
                    ...activityCounts(interval),
                    { $sort: { _id: 1 } },
                ], { maxTimeMS: QUERY_TIMEOUT }).toArray();
                return { start: ALL_TIME_START.toISOString(), end, unit: period, series: serializeActivity(rows) };
            }

            const periodStart = new Date(start);
            const partialStart = period === "month" && periodStart < ALL_TIME_START && ALL_TIME_START < stop;
            const from = partialStart ? ALL_TIME_START : periodStart;
            const { unit, size } = CHART_STEPS[period];
            const timezone = unit === "day" ? timeZone : "UTC";
            const window = [{ $match: { bucket: { $gte: from, $lt: stop, $lte: until } } }];
            const lastLegacyHour = startOfBucket(Math.min(stop.getTime() - 1, until.getTime()), "hour");
            const sources = reportSources(window, {
                $gte: startOfBucket(from, "hour"), $lt: offsetBucket(lastLegacyHour, "hour", 1), $lte: until,
            }, excludedIps);
            // Anchor minutes to the selected interval so half-hour time zones keep local hour boundaries.
            const stepMs = size * 60_000;
            const dayStart = (date) => ({ $dateTrunc: { date, unit, timezone } });
            const clipStart = (date) => partialStart ? { $max: [from, date] } : date;
            const interval = unit === "day"
                ? clipStart(dayStart("$bucket"))
                : { $add: [from, { $multiply: [stepMs, { $floor: { $divide: [{ $subtract: ["$bucket", from] }, stepMs] } }] }] };
            const tickStart = partialStart ? dayStart(from) : from;
            const [data] = await counters.aggregate([
                ...sources.counters,
                projectViewsUnion(projectViews.collectionName, sources.projectViews, interval),
                { $facet: { series: activityCounts(interval) } },
                { $set: { bucketStarts: { $map: {
                    input: { $range: [0, { $toInt: { $divide: [
                        { $dateDiff: { startDate: tickStart, endDate: stop, unit, timezone } }, size,
                    ] } }] },
                    as: "index",
                    in: clipStart({ $dateAdd: { startDate: tickStart, unit, amount: { $multiply: ["$$index", size] }, timezone } }),
                } } } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();
            const counts = new Map(data?.series.map((entry) => [entry._id.getTime(), entry]));
            const series = (data?.bucketStarts ?? []).filter((date) => date <= until).map((date) => {
                const entry = counts.get(date.getTime());
                return { bucket: date.toISOString(), visits: entry?.visits ?? 0, projectViews: entry?.projectViews ?? 0 };
            });
            const ticks = (data?.bucketStarts ?? []).map((date) => date.toISOString());
            return {
                start: partialStart ? from.toISOString() : start, end, partialStart,
                unit: unit === "minute" && size === 60 ? "hour" : unit, series, ticks,
            };
        },

        async stats(period, timeZone = "UTC", excludedCrawlerIps = [], { allTime = false, summaryOffset } = {}) {
            const size = PERIODS.get(period);
            const timestamp = now();
            // Hourly counters have already been aggregated in UTC and cannot be split at local half-hours.
            const timezone = period === "hour" ? "UTC" : timeZone;
            const currentUtc = startOfBucket(timestamp, period);
            const padding = timezone === "UTC" ? 0 : 2;
            const windowStart = offsetBucket(offsetBucket(currentUtc, period, 1 - size), "day", -padding);
            const earliest = allTime && windowStart < ALL_TIME_START ? ALL_TIME_START : windowStart;
            const latest = offsetBucket(offsetBucket(currentUtc, period, 1), "day", padding);
            const trunc = { unit: period, timezone };
            if (period === "week") trunc.startOfWeek = "Monday";
            const bucket = (date) => ({ $dateTrunc: { date, ...trunc } });
            const current = bucket(new Date(timestamp));
            const bucketAt = (amount) => bucket({ $dateAdd: { startDate: current, unit: period, amount, timezone } });

            const bounds = [
                { $gte: ["$bucket", bucketAt(1 - size)] },
                { $lt: ["$bucket", bucketAt(1)] },
            ];
            if (period === "month" && !allTime) {
                // Only the calendar month containing the cutoff starts partway through.
                bounds.push({ $or: [
                    { $lt: ["$bucket", bucket(ALL_TIME_START)] },
                    { $gte: ["$bucket", ALL_TIME_START] },
                ] });
            }
            const reportWindow = [
                { $match: { bucket: { $gte: earliest, $lt: latest } } },
                { $match: { $expr: { $and: bounds } } },
            ];
            const sources = reportSources(reportWindow, { $gte: earliest, $lt: latest }, excludedCrawlerIps);
            const interval = bucket("$bucket");
            const facets = { series: activityCounts(interval) };
            if (!allTime) {
                const scope = summaryOffset === undefined ? undefined : {
                    $expr: { $eq: [interval, bucketAt(summaryOffset < size ? -summaryOffset : 0)] },
                };
                facets.projects = projectRanking(scope);
            }
            const [data] = await counters.aggregate([
                ...sources.counters,
                projectViewsUnion(projectViews.collectionName, sources.projectViews, interval),
                { $facet: facets },
                { $set: {
                    bucketStarts: { $map: { input: { $range: [1 - size, 1] }, as: "offset", in: bucketAt("$$offset") } },
                    nextBucket: bucketAt(1),
                } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();

            const byBucket = new Map(data?.series.map((entry) => [entry._id.getTime(), entry]));
            const series = (data?.bucketStarts ?? []).map((start) => {
                const entry = byBucket.get(start.getTime());
                return { bucket: start.toISOString(), visits: entry?.visits ?? 0, projectViews: entry?.projectViews ?? 0 };
            });

            return {
                asOf: new Date(timestamp).toISOString(),
                totalVisits: series.reduce((sum, entry) => sum + entry.visits, 0),
                totalProjectViews: series.reduce((sum, entry) => sum + entry.projectViews, 0),
                nextBucket: data?.nextBucket?.toISOString() ?? null,
                series,
                projects: serializeRanking(data?.projects),
            };
        },
    };
}
