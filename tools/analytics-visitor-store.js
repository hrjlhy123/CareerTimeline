import { normalizePublicIp } from "./analytics-client-ip.js";
import { isVisitorSort, visitorDeviceLabels, visitorOrdering } from "./analytics-visitor-sort.js";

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
const DEVICE_TYPES = [...visitorDeviceLabels.keys()];
const PAGE_SIZE = 15;
const VISITOR_CHART_LIMIT = 5;
const MAP_IP_PAGE_SIZE = 30;
const HISTORY_PAGE_SIZE = 100;
const HISTORY_INTERVALS = [15, 30, 60, 120, 240, 360, 720, 1440, 2880, 10080, 20160, 43200, 129600, 525600];
const MINUTE = 60_000;
const MAX_HISTORY_BARS = 80;
const MAP_LIMIT = 160;
const BLOCK_CACHE_MS = 10_000;
const QUERY_TIMEOUT = 3000;
export const MAX_VISIT_SECONDS = DAY / 1000;
export const MAX_VISIT_SEGMENTS = 128;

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
    const { range = "30d", status = "all", search = "", page = "1", sort, direction } = query;
    if (!VISITOR_WINDOWS.has(range) || !STATUSES.has(status) || typeof search !== "string" ||
        search.length > 80 || !isPageNumber(page)) return null;

    const term = search.trim();
    const filters = { range, status, search: normalizePublicIp(term) ?? term, page: Number(page) };
    if (sort === undefined && direction === undefined) return filters;
    return isVisitorSort(sort, direction) ? { ...filters, sort, direction } : null;
}

function isPageNumber(value) {
    return typeof value === "string" && /^[1-9]\d{0,4}$/.test(value);
}

export function parseVisitorMapFilters(query) {
    const filters = parseVisitorFilters(query);
    const validCoordinate = (value, limit) => typeof value === "string" && value.length <= 24 &&
        /^-?\d+(?:\.\d+)?$/.test(value) && Math.abs(Number(value)) <= limit;
    if (!filters || !validCoordinate(query.latitude, 90) || !validCoordinate(query.longitude, 180)) return null;
    return { ...filters, latitude: Number(query.latitude), longitude: Number(query.longitude) };
}

function visitorGroups({ range, status, search }, time, excludedIps = []) {
    const age = VISITOR_WINDOWS.get(range);
    const visitsMatch = {
        ...(age ? { seenAt: { $gte: subtractAge(time, age) } } : {}),
        ...(excludedIps.length ? { ip: { $nin: excludedIps } } : {}),
    };
    const conditions = [];
    if (status !== "all") conditions.push({ blocked: status === "blocked" });
    if (search) {
        const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        conditions.push({ $or: ["_id", "location.city", "location.country", "location.countryCode"]
            .map((field) => ({ [field]: literal })) });
    }
    return [
        ...(age || excludedIps.length ? [{ $match: visitsMatch }] : []),
        { $sort: { seenAt: -1 } },
        { $group: {
            _id: "$ip", visits: { $sum: 1 },
            lastSeenAt: { $first: "$seenAt" }, location: { $first: "$location" },
            lastArrival: { $first: "$arrival" },
            devices: { $addToSet: { $cond: [{ $in: ["$device", DEVICE_TYPES] }, "$device", "unknown"] } },
            activeSeconds: { $sum: "$visibleSeconds" },
            timedVisits: { $sum: { $cond: [{ $isNumber: "$visibleSeconds" }, 1, 0] } },
            lastVisitSeconds: { $first: { $ifNull: ["$visibleSeconds", null] } },
        } },
        // Keep older blocks manageable after their visit records expire.
        { $unionWith: { coll: "analyticsIpBlocks", pipeline: [
            ...(excludedIps.length ? [{ $match: { _id: { $nin: excludedIps } } }] : []),
            { $project: { blockedAt: 1 } },
        ] } },
        { $group: {
            _id: "$_id", visits: { $sum: "$visits" }, blockedAt: { $max: "$blockedAt" },
            lastSeenAt: { $max: "$lastSeenAt" }, location: { $max: "$location" },
            lastArrival: { $max: "$lastArrival" },
            devices: { $max: "$devices" }, activeSeconds: { $sum: "$activeSeconds" },
            timedVisits: { $sum: "$timedVisits" }, lastVisitSeconds: { $max: "$lastVisitSeconds" },
        } },
        { $set: { blocked: { $ne: ["$blockedAt", null] } } },
        ...conditions.map((condition) => ({ $match: condition })),
    ];
}

export function parseVisitorHistoryFilters(query) {
    const { ip, range = "30d", page = "1", bucket, minutes } = query;
    const address = normalizePublicIp(ip);
    if (!address || !VISITOR_WINDOWS.has(range) || !isPageNumber(page)) return null;
    const filters = { ip: address, range, page: Number(page) };
    if (bucket === undefined && minutes === undefined) return filters;
    if (typeof bucket !== "string" || bucket.length !== 24 || typeof minutes !== "string") return null;
    const bucketStart = new Date(bucket);
    const intervalMinutes = Number(minutes);
    if (!Number.isFinite(bucketStart.getTime()) || bucketStart.toISOString() !== bucket ||
        String(intervalMinutes) !== minutes || !HISTORY_INTERVALS.includes(intervalMinutes)) return null;
    return { ...filters, bucketStart, intervalMinutes };
}

function visitHistoryFilter(ip, range, time) {
    const age = VISITOR_WINDOWS.get(range);
    return age ? { ip, seenAt: { $gte: subtractAge(time, age) } } : { ip };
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
            return visits.createIndexes([{ key: { seenAt: -1 } }, { key: { ip: 1, seenAt: -1, _id: -1 } }]);
        },

        async recordVisit(ip, { visitId, device = "unknown", seenAt = now(), arrival = null, countingMode, trafficClass } = {}) {
            const visit = { ip, seenAt: new Date(seenAt), location: locate?.(ip) ?? null, device };
            if (arrival) visit.arrival = arrival;
            if (countingMode) visit.countingMode = countingMode;
            if (trafficClass) visit.trafficClass = trafficClass;
            if (!visitId) {
                await visits.insertOne(visit);
                return visit.seenAt;
            }

            const filter = { _id: visitKey(ip, visitId) };
            const projection = { _id: 0, seenAt: 1, ...(countingMode ? { countingMode: 1 } : {}) };
            const options = { projection, maxTimeMS: QUERY_TIMEOUT };
            const reportedTime = (record) => countingMode && record?.countingMode !== countingMode ? null : record?.seenAt ?? null;
            // A retry must use the visit's original time, even after the next interval begins.
            try {
                const recorded = await visits.findOneAndUpdate(filter, { $setOnInsert: visit }, {
                    ...options, upsert: true, returnDocument: "after",
                });
                return reportedTime(recorded);
            } catch (error) {
                if (error.code !== 11000) throw error;
                return reportedTime(await visits.findOne(filter, options));
            }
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

        async recordPageDuration(ip, { visitId, segment, startedSeconds, visibleSeconds, name, year }) {
            const time = now();
            const end = new Date(time);
            const page = {
                segment, startedSeconds,
                ...(year === undefined ? {} : { year }),
                ...(name === undefined ? {} : { name }),
            };
            const boundedSeconds = (offset) => ({
                $max: [0, { $min: [visibleSeconds, { $subtract: ["$$visitAge", offset] }] }],
            });
            const updateSegment = { $map: { input: "$$entries", as: "entry", in: { $cond: [
                { $eq: ["$$entry.segment", segment] },
                { $mergeObjects: ["$$entry", { visibleSeconds: {
                    $max: ["$$entry.visibleSeconds", boundedSeconds("$$entry.startedSeconds")],
                } }] },
                "$$entry",
            ] } } };
            const appendSegment = { $cond: [
                // The browser starts counting before the registration reaches the server.
                { $lte: [startedSeconds, { $add: ["$$visitAge", 1] }] },
                { $concatArrays: ["$$entries", [{ $mergeObjects: [
                    { $literal: page }, { visibleSeconds: boundedSeconds(startedSeconds) },
                ] }]] },
                "$$entries",
            ] };
            await visits.updateOne({
                _id: visitKey(ip, visitId),
                ip,
                seenAt: { $gte: new Date(time - DAY), $lte: end },
            }, [{ $set: { pageSegments: { $let: {
                vars: {
                    entries: { $ifNull: ["$pageSegments", []] },
                    visitAge: { $floor: { $divide: [{ $subtract: [end, "$seenAt"] }, 1000] } },
                },
                // Merge into the visit atomically so overlapping reports for other segments survive.
                in: { $cond: [{ $in: [segment, "$$entries.segment"] }, updateSegment, appendSegment] },
            } } } }]);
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

        async historyOverview({ ip, range }) {
            const filter = visitHistoryFilter(ip, range, now());
            const boundary = (direction) => visits.findOne(filter, {
                sort: { seenAt: direction }, projection: { _id: 0, seenAt: 1 }, maxTimeMS: QUERY_TIMEOUT,
            });
            const [first, last] = await Promise.all([boundary(1), boundary(-1)]);
            if (!first || !last) return { intervalMinutes: HISTORY_INTERVALS[0], buckets: [], entries: [] };

            // Fit the observed span rather than the filter window so a short burst can still use 15-minute bins.
            const span = last.seenAt - first.seenAt;
            const intervalMinutes = HISTORY_INTERVALS.find((size) => span < size * MINUTE * (MAX_HISTORY_BARS - 1))
                ?? HISTORY_INTERVALS.at(-1);
            const [overview] = await visits.aggregate([
                { $match: filter },
                { $facet: {
                    buckets: [
                        { $group: {
                            _id: { $dateTrunc: { date: "$seenAt", unit: "minute", binSize: intervalMinutes } },
                            count: { $sum: 1 },
                        } },
                        { $sort: { _id: 1 } },
                        { $project: { _id: 0, start: "$_id", count: 1 } },
                    ],
                    entries: [
                        { $group: {
                            _id: {
                                known: { $ne: [{ $type: "$arrival.entryProject" }, "missing"] },
                                project: { $ifNull: ["$arrival.entryProject", null] },
                            },
                            visits: { $sum: 1 },
                            activeSeconds: { $sum: "$visibleSeconds" },
                            timedVisits: { $sum: { $cond: [{ $isNumber: "$visibleSeconds" }, 1, 0] } },
                        } },
                        { $project: {
                            _id: 0, entryKnown: "$_id.known", entryProject: "$_id.project", visits: 1, timedVisits: 1,
                            activeSeconds: { $cond: [{ $gt: ["$timedVisits", 0] }, "$activeSeconds", null] },
                        } },
                        { $sort: { activeSeconds: -1, visits: -1, entryProject: 1 } },
                    ],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();
            return { intervalMinutes, buckets: overview?.buckets ?? [], entries: overview?.entries ?? [] };
        },

        async history({ ip, range, page, bucketStart, intervalMinutes }) {
            const filter = visitHistoryFilter(ip, range, now());
            if (bucketStart) {
                const start = Math.max(bucketStart.getTime(), filter.seenAt?.$gte.getTime() ?? bucketStart.getTime());
                filter.seenAt = { $gte: new Date(start), $lt: new Date(bucketStart.getTime() + intervalMinutes * MINUTE) };
            }
            const [result] = await visits.aggregate([
                { $match: filter },
                { $sort: { seenAt: -1, _id: -1 } },
                { $facet: {
                    rows: [
                        { $skip: (page - 1) * HISTORY_PAGE_SIZE },
                        { $limit: HISTORY_PAGE_SIZE },
                        { $project: {
                            _id: 0, seenAt: 1,
                            device: { $ifNull: ["$device", "unknown"] },
                            visibleSeconds: { $ifNull: ["$visibleSeconds", null] },
                            arrival: { $ifNull: ["$arrival", null] },
                            pageSegments: { $ifNull: ["$pageSegments", []] },
                        } },
                    ],
                    totals: [{ $group: { _id: null, count: { $sum: 1 }, maxVisibleSeconds: { $max: "$visibleSeconds" } } }],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT }).toArray();

            const history = result?.rows ?? [];
            history.reverse();
            for (const visit of history) visit.pageSegments.sort((a, b) => a.segment - b.segment);
            const totals = result?.totals?.[0];
            return {
                visits: history, total: totals?.count ?? 0, pageSize: HISTORY_PAGE_SIZE,
                maxVisibleSeconds: totals?.maxVisibleSeconds ?? null,
            };
        },

        async list(filters, currentIp, excludedIps) {
            const { stages, order, options } = visitorOrdering(filters, currentIp);
            const [result] = await visits.aggregate([
                ...visitorGroups(filters, now(), excludedIps),
                { $facet: {
                    totals: [{ $count: "count" }],
                    rows: [
                        ...stages,
                        { $sort: order },
                        { $skip: (filters.page - 1) * PAGE_SIZE },
                        { $limit: PAGE_SIZE },
                        { $project: {
                            _id: 0, ip: "$_id", visits: 1, lastSeenAt: 1, location: 1, blocked: 1,
                            lastArrival: { $ifNull: ["$lastArrival", null] },
                            devices: { $ifNull: ["$devices", []] },
                            activeSeconds: { $cond: [{ $gt: ["$timedVisits", 0] }, "$activeSeconds", null] },
                            timedVisits: 1, lastVisitSeconds: { $ifNull: ["$lastVisitSeconds", null] },
                        } },
                    ],
                    visits: [
                        { $match: { visits: { $gt: 0 } } },
                        { $sort: { visits: -1, _id: 1 } },
                        { $limit: VISITOR_CHART_LIMIT },
                        { $project: { _id: 0, ip: "$_id", visits: 1 } },
                    ],
                    devices: [
                        { $unwind: "$devices" },
                        { $group: { _id: "$devices", ips: { $sum: 1 } } },
                        { $project: { _id: 0, device: "$_id", ips: 1 } },
                    ],
                    activeTime: [
                        { $match: { timedVisits: { $gt: 0 } } },
                        { $sort: { activeSeconds: -1, _id: 1 } },
                        { $limit: VISITOR_CHART_LIMIT },
                        { $project: { _id: 0, ip: "$_id", activeSeconds: 1 } },
                    ],
                    places: [
                        { $match: {
                            visits: { $gt: 0 },
                            "location.latitude": { $type: "number" },
                            "location.longitude": { $type: "number" },
                        } },
                        { $group: {
                            _id: { latitude: "$location.latitude", longitude: "$location.longitude" },
                            location: { $max: "$location" }, visits: { $sum: "$visits" }, addresses: { $sum: 1 },
                        } },
                        { $sort: { visits: -1, "_id.latitude": 1, "_id.longitude": 1 } },
                        { $limit: MAP_LIMIT + 1 },
                    ],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT, allowDiskUse: true, ...options }).toArray();

            const places = result?.places ?? [];
            return {
                rows: result?.rows ?? [],
                total: result?.totals?.[0]?.count ?? 0,
                pageSize: PAGE_SIZE,
                charts: {
                    visits: result?.visits ?? [], devices: result?.devices ?? [], activeTime: result?.activeTime ?? [],
                },
                places: places.slice(0, MAP_LIMIT).map(({ location, visits, addresses }) => ({ ...location, visits, addresses })),
                mapTruncated: places.length > MAP_LIMIT,
                geoConfigured: Boolean(locate),
            };
        },

        async mapIps(filters, currentIp, excludedIps) {
            const { stages, order, options } = visitorOrdering(filters, currentIp);
            const orderFields = Object.keys(order).map((field) => [field, 1]);
            const [result] = await visits.aggregate([
                ...visitorGroups(filters, now(), excludedIps),
                ...stages,
                { $project: { visits: 1, location: 1, ...Object.fromEntries(orderFields) } },
                // Number rows before filtering by location so the table can jump to the IP's page.
                { $setWindowFields: {
                    sortBy: order,
                    output: { position: { $sum: 1, window: { documents: ["unbounded", "current"] } } },
                } },
                { $match: { visits: { $gt: 0 }, "location.latitude": filters.latitude, "location.longitude": filters.longitude } },
                { $facet: {
                    totals: [{ $count: "count" }],
                    rows: [
                        { $sort: { position: 1 } },
                        { $skip: (filters.page - 1) * MAP_IP_PAGE_SIZE },
                        { $limit: MAP_IP_PAGE_SIZE },
                        { $project: { _id: 0, ip: "$_id", tablePage: { $ceil: { $divide: ["$position", PAGE_SIZE] } } } },
                    ],
                } },
            ], { maxTimeMS: QUERY_TIMEOUT, allowDiskUse: true, ...options }).toArray();
            return { rows: result?.rows ?? [], total: result?.totals?.[0]?.count ?? 0, pageSize: MAP_IP_PAGE_SIZE };
        },
    };
}
