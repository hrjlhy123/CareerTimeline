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

export function createAnalyticsStore(db, projectCollection = "projects", now = Date.now) {
    const counters = db.collection("analyticsHourly");
    const projects = db.collection(projectCollection);

    return {
        ensureIndexes() {
            return counters.createIndex({ bucket: 1 }, { expireAfterSeconds: RETENTION_SECONDS });
        },

        async record(event) {
            if (event.type === "project") {
                const project = await projects.findOne({ year: event.year, name: event.name }, {
                    projection: { _id: 1 }, maxTimeMS: QUERY_TIMEOUT,
                });
                if (!project) return false;
            }

            const bucket = startOfBucket(now(), "hour");
            const key = { bucket, type: event.type };
            if (event.type === "project") {
                key.year = event.year;
                key.name = event.name;
            }
            const filter = { _id: key };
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

        async stats(period) {
            const size = PERIODS.get(period);
            const current = startOfBucket(now(), period);
            const first = offsetBucket(current, period, 1 - size);
            const end = offsetBucket(current, period, 1);
            const trunc = { date: "$bucket", unit: period, timezone: "UTC" };
            if (period === "week") trunc.startOfWeek = "Monday";

            const [data] = await counters.aggregate([
                { $match: { bucket: { $gte: first, $lt: end } } },
                { $facet: {
                    series: [
                        { $group: {
                            _id: { $dateTrunc: trunc },
                            visits: { $sum: { $cond: [{ $eq: ["$_id.type", "visit"] }, "$count", 0] } },
                            projectViews: { $sum: { $cond: [{ $eq: ["$_id.type", "project"] }, "$count", 0] } },
                        } },
                    ],
                    projects: [
                        { $match: { "_id.type": "project" } },
                        { $group: { _id: { name: "$_id.name", year: "$_id.year" }, views: { $sum: "$count" } } },
                        { $sort: { views: -1, "_id.name": 1, "_id.year": -1 } },
                        { $limit: 10 },
                    ],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();

            const byBucket = new Map(data?.series.map((entry) => [entry._id.getTime(), entry]));
            const series = Array.from({ length: size }, (_, index) => {
                const bucket = offsetBucket(first, period, index);
                const entry = byBucket.get(bucket.getTime());
                return { bucket: bucket.toISOString(), visits: entry?.visits ?? 0, projectViews: entry?.projectViews ?? 0 };
            });

            return {
                totalVisits: series.reduce((sum, entry) => sum + entry.visits, 0),
                totalProjectViews: series.reduce((sum, entry) => sum + entry.projectViews, 0),
                series,
                projects: (data?.projects ?? []).map(({ _id, views }) => ({ ..._id, views })),
            };
        },
    };
}
