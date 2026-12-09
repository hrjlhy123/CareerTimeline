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

        async record(event, ip = null) {
            const timestamp = now();
            if (event.type === "project") {
                const project = await projects.findOne({ year: event.year, name: event.name }, {
                    projection: { _id: 1 }, maxTimeMS: QUERY_TIMEOUT,
                });
                if (!project) return false;
                if (!ip) return true;

                // Keep minute precision for report boundaries in time zones with fractional-hour offsets.
                const bucket = new Date(timestamp);
                bucket.setUTCSeconds(0, 0);
                const ipHash = createHash("sha256").update(ip).digest("hex");
                const filter = { _id: { projectId: project._id, ipHash, bucket } };
                try {
                    await projectViews.updateOne(filter, {
                        $setOnInsert: { bucket, year: event.year, name: event.name, source: event.source ?? null },
                    }, { upsert: true, maxTimeMS: QUERY_TIMEOUT });
                } catch (error) {
                    if (error.code !== 11000) throw error;
                }
                return true;
            }

            const bucket = startOfBucket(timestamp, "hour");
            const filter = { _id: { bucket, type: event.type } };
            const increment = { $inc: { count: 1 } };

            try {
                await counters.updateOne(filter, { ...increment, $setOnInsert: { bucket } }, { upsert: true });
            } catch (error) {
                // Two first events for the same key can race to create the counter.
                if (error.code !== 11000) throw error;
                await counters.updateOne(filter, increment);
            }
            return true;
        },

        async stats(period, timeZone = "UTC") {
            const size = PERIODS.get(period);
            const timestamp = now();
            // Hourly counters have already been aggregated in UTC and cannot be split at local half-hours.
            const timezone = period === "hour" ? "UTC" : timeZone;
            const currentUtc = startOfBucket(timestamp, period);
            const padding = timezone === "UTC" ? 0 : 2;
            const earliest = offsetBucket(offsetBucket(currentUtc, period, 1 - size), "day", -padding);
            const latest = offsetBucket(offsetBucket(currentUtc, period, 1), "day", padding);
            const trunc = { unit: period, timezone };
            if (period === "week") trunc.startOfWeek = "Monday";
            const bucket = (date) => ({ $dateTrunc: { date, ...trunc } });
            const current = bucket(new Date(timestamp));
            const bucketAt = (amount) => bucket({ $dateAdd: { startDate: current, unit: period, amount, timezone } });

            const reportWindow = [
                { $match: { bucket: { $gte: earliest, $lt: latest } } },
                { $match: { $expr: { $and: [
                    { $gte: ["$bucket", bucketAt(1 - size)] },
                    { $lt: ["$bucket", bucketAt(1)] },
                ] } } },
            ];
            const [data] = await counters.aggregate([
                ...reportWindow,
                { $unionWith: {
                    coll: projectViews.collectionName,
                    pipeline: [
                        ...reportWindow,
                        { $sort: { bucket: 1, _id: 1 } },
                        { $group: {
                            _id: { interval: bucket("$bucket"), projectId: "$_id.projectId", ipHash: "$_id.ipHash" },
                            firstView: { $first: "$$ROOT" },
                        } },
                        { $project: {
                            _id: { type: { $literal: "project" }, name: "$firstView.name", year: "$firstView.year" },
                            count: { $literal: 1 },
                            bucket: "$_id.interval",
                            source: "$firstView.source",
                        } },
                    ],
                } },
                { $facet: {
                    series: [
                        { $group: {
                            _id: bucket("$bucket"),
                            visits: { $sum: { $cond: [{ $eq: ["$_id.type", "visit"] }, "$count", 0] } },
                            projectViews: { $sum: { $cond: [{ $eq: ["$_id.type", "project"] }, "$count", 0] } },
                        } },
                    ],
                    projects: [
                        { $match: { "_id.type": "project" } },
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
                    ],
                } },
                { $set: { bucketStarts: {
                    $map: { input: { $range: [1 - size, 1] }, as: "offset", in: bucketAt("$$offset") },
                } } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();

            const byBucket = new Map(data?.series.map((entry) => [entry._id.getTime(), entry]));
            const series = (data?.bucketStarts ?? []).map((start) => {
                const entry = byBucket.get(start.getTime());
                return { bucket: start.toISOString(), visits: entry?.visits ?? 0, projectViews: entry?.projectViews ?? 0 };
            });

            return {
                totalVisits: series.reduce((sum, entry) => sum + entry.visits, 0),
                totalProjectViews: series.reduce((sum, entry) => sum + entry.projectViews, 0),
                series,
                projects: (data?.projects ?? []).map(({ _id, views, sources }) => ({ ..._id, views, sources })),
            };
        },
    };
}
