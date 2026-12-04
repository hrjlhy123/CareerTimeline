import { normalizePublicIp } from "./analytics-client-ip.js";

const DAY = 24 * 60 * 60 * 1000;
const VISITOR_WINDOWS = new Map([
    ["24h", { days: 1 }], ["7d", { days: 7 }], ["30d", { days: 30 }],
    ["90d", { days: 90 }], ["1y", { months: 12 }], ["all", null],
]);
const HISTORY_AGES = new Map([
    ["1y", { months: 12 }], ["3m", { months: 3 }], ["1m", { months: 1 }],
    ["2w", { days: 14 }], ["1w", { days: 7 }], ["3d", { days: 3 }], ["1d", { days: 1 }],
]);
const STATUSES = new Set(["all", "allowed", "blocked"]);
const PAGE_SIZE = 15;
const MAP_LIMIT = 160;
const BLOCK_CACHE_MS = 10_000;
const QUERY_TIMEOUT = 3000;
export const MAX_VISIT_SECONDS = DAY / 1000;

const visitKey = (ip, visitId) => `${ip}/${visitId}`;

function subtractAge(timestamp, { months, days }) {
    if (!months) return new Date(timestamp - days * DAY);

    const cutoff = new Date(timestamp);
    const day = cutoff.getUTCDate();
    cutoff.setUTCDate(1);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    const endOfMonth = new Date(cutoff);
    endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
    cutoff.setUTCDate(Math.min(day, endOfMonth.getUTCDate()));
    return cutoff;
}

export function parseVisitorFilters(query) {
    const { range = "30d", status = "all", search = "", page = "1" } = query;
    if (!VISITOR_WINDOWS.has(range) || !STATUSES.has(status) || typeof search !== "string" ||
        search.length > 80 || typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page)) return null;

    const term = search.trim();
    return { range, status, search: normalizePublicIp(term) ?? term, page: Number(page) };
}

export function parseVisitorHistoryDeletion(body) {
    const { ip, olderThan } = body ?? {};
    if (ip !== undefined && olderThan === undefined) {
        const address = normalizePublicIp(ip);
        return address ? { ip: address } : null;
    }
    return ip === undefined && HISTORY_AGES.has(olderThan) ? { olderThan } : null;
}

export function createAnalyticsVisitorStore(db, { locate = null, now = Date.now, onBlockReadError = () => {} } = {}) {
    const visits = db.collection("analyticsVisitorHistory");
    const blocks = db.collection("analyticsIpBlocks");
    let knownBlocks = new Set();
    let refreshAfter = 0;
    let refreshing;

    function blockedAddresses() {
        if (now() < refreshAfter) return Promise.resolve(knownBlocks);
        if (!refreshing) {
            const pending = blocks.find({}, { projection: { _id: 1 }, maxTimeMS: 1200 }).toArray()
                .then((rows) => {
                    if (refreshing === pending) knownBlocks = new Set(rows.map((row) => row._id));
                })
                .catch(onBlockReadError)
                .then(() => {
                    if (refreshing !== pending) return blockedAddresses();
                    refreshAfter = now() + BLOCK_CACHE_MS;
                    refreshing = null;
                    return knownBlocks;
                });
            refreshing = pending;
        }
        return refreshing;
    }

    return {
        ensureIndexes() {
            return visits.createIndexes([{ key: { seenAt: -1 } }, { key: { ip: 1 } }]);
        },

        async recordVisit(ip, { visitId, device = "unknown", seenAt = now(), arrival = null } = {}) {
            const visit = { ip, seenAt: new Date(seenAt), location: locate?.(ip) ?? null, device };
            if (arrival) visit.arrival = arrival;
            if (!visitId) {
                await visits.insertOne(visit);
                return true;
            }

            const result = await visits.updateOne({ _id: visitKey(ip, visitId) }, {
                $setOnInsert: visit,
            }, { upsert: true });
            return result.upsertedCount > 0;
        },

        async recordDuration(ip, visitId, visibleSeconds) {
            const time = now();
            const end = new Date(time);
            await visits.updateOne({
                _id: visitKey(ip, visitId),
                ip,
                seenAt: { $gte: new Date(time - DAY), $lte: end },
            }, [{ $set: {
                // Bound the reported time by the age of the registered visit.
                visibleSeconds: { $max: ["$visibleSeconds", { $min: [
                    visibleSeconds,
                    { $floor: { $divide: [{ $subtract: [end, "$seenAt"] }, 1000] } },
                ] }] },
            } }]);
        },

        async isBlocked(ip) {
            return ip ? (await blockedAddresses()).has(ip) : false;
        },

        async setBlocked(ip, blocked) {
            if (blocked) {
                await blocks.updateOne({ _id: ip }, { $setOnInsert: { blockedAt: new Date(now()) } }, { upsert: true });
                knownBlocks.add(ip);
            } else {
                await blocks.deleteOne({ _id: ip });
                knownBlocks.delete(ip);
            }
            refreshing = null;
            refreshAfter = 0;
        },

        async deleteHistory({ ip, olderThan }) {
            const age = HISTORY_AGES.get(olderThan);
            if (!ip && !age) throw new TypeError("A visitor IP or history age is required.");
            const filter = ip ? { ip } : { seenAt: { $lt: subtractAge(now(), age) } };
            const result = await visits.deleteMany(filter);
            return result.deletedCount;
        },

        async list({ range, status, search, page }) {
            const age = VISITOR_WINDOWS.get(range);
            const conditions = [];
            if (status !== "all") conditions.push({ blocked: status === "blocked" });
            if (search) {
                const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
                conditions.push({ $or: ["_id", "location.city", "location.country", "location.countryCode"]
                    .map((field) => ({ [field]: literal })) });
            }

            const [result] = await visits.aggregate([
                ...(age ? [{ $match: { seenAt: { $gte: subtractAge(now(), age) } } }] : []),
                { $sort: { seenAt: -1 } },
                { $group: {
                    _id: "$ip", visits: { $sum: 1 },
                    lastSeenAt: { $first: "$seenAt" }, location: { $first: "$location" },
                    lastArrival: { $first: "$arrival" },
                    devices: { $addToSet: { $ifNull: ["$device", "unknown"] } },
                    activeSeconds: { $sum: "$visibleSeconds" },
                    timedVisits: { $sum: { $cond: [{ $isNumber: "$visibleSeconds" }, 1, 0] } },
                    lastVisitSeconds: { $first: { $ifNull: ["$visibleSeconds", null] } },
                } },
                // Keep older blocks manageable after their visit records expire.
                { $unionWith: { coll: "analyticsIpBlocks", pipeline: [{ $project: { blockedAt: 1 } }] } },
                { $group: {
                    _id: "$_id", visits: { $sum: "$visits" }, blockedAt: { $max: "$blockedAt" },
                    lastSeenAt: { $max: "$lastSeenAt" }, location: { $max: "$location" },
                    lastArrival: { $max: "$lastArrival" },
                    devices: { $max: "$devices" }, activeSeconds: { $sum: "$activeSeconds" },
                    timedVisits: { $sum: "$timedVisits" }, lastVisitSeconds: { $max: "$lastVisitSeconds" },
                } },
                { $set: { blocked: { $ne: ["$blockedAt", null] } } },
                ...conditions.map((condition) => ({ $match: condition })),
                { $facet: {
                    totals: [{ $count: "count" }],
                    rows: [
                        { $sort: { visits: -1, lastSeenAt: -1, _id: 1 } },
                        { $skip: (page - 1) * PAGE_SIZE },
                        { $limit: PAGE_SIZE },
                        { $project: {
                            _id: 0, ip: "$_id", visits: 1, lastSeenAt: 1, location: 1, blocked: 1,
                            lastArrival: { $ifNull: ["$lastArrival", null] },
                            devices: { $ifNull: ["$devices", []] },
                            activeSeconds: { $cond: [{ $gt: ["$timedVisits", 0] }, "$activeSeconds", null] },
                            timedVisits: 1, lastVisitSeconds: { $ifNull: ["$lastVisitSeconds", null] },
                        } },
                    ],
                    places: [
                        { $match: {
                            visits: { $gt: 0 },
                            "location.latitude": { $type: "number" },
                            "location.longitude": { $type: "number" },
                        } },
                        { $group: { _id: "$location", visits: { $sum: "$visits" }, addresses: { $sum: 1 } } },
                        { $sort: { visits: -1, "_id.latitude": 1, "_id.longitude": 1 } },
                        { $limit: MAP_LIMIT + 1 },
                    ],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT, allowDiskUse: true }).toArray();

            const places = result?.places ?? [];
            return {
                rows: result?.rows ?? [],
                total: result?.totals?.[0]?.count ?? 0,
                pageSize: PAGE_SIZE,
                places: places.slice(0, MAP_LIMIT).map(({ _id, ...counts }) => ({ ..._id, ...counts })),
                mapTruncated: places.length > MAP_LIMIT,
                geoConfigured: Boolean(locate),
            };
        },
    };
}
