import { normalizePublicIp } from "./analytics-client-ip.js";

export const KNOWN_CRAWLER_CIDRS = Object.freeze([
    "66.249.70.64/27",
    "66.249.70.128/27",
    "52.167.144.0/24",
    "40.77.167.0/24",
]);

export const SUSPECTED_AUTOMATION_IPS = Object.freeze([
    "135.232.20.17",
    "135.232.20.19",
    "72.152.84.15",
    "72.152.84.13",
    "9.169.121.184",
    "9.169.121.185",
    "74.179.68.123",
]);

const suspectedIps = new Set(SUSPECTED_AUTOMATION_IPS);
const cacheMs = 10_000;
const maxTimeMS = 2000;

function expandIpv4Cidr(cidr) {
    const [address, prefixLength] = cidr.split("/");
    const start = address.split(".").reduce((result, octet) => result * 256 + Number(octet), 0);
    const length = 2 ** (32 - Number(prefixLength));

    return Array.from({ length }, (_, offset) => {
        const value = start + offset;
        return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
    });
}

const crawlerRanges = new Map(KNOWN_CRAWLER_CIDRS.map((cidr) => [cidr, expandIpv4Cidr(cidr)]));
const crawlerIps = new Set(expandCrawlerCidrs());

export function expandCrawlerCidrs() {
    return [...crawlerRanges.values()].flat();
}

function normalizeTarget(value) {
    if (typeof value !== "string") return null;
    const target = value.trim();
    return crawlerRanges.has(target) ? target : normalizePublicIp(target);
}

function readTargets(values, normalize) {
    return Array.isArray(values) ? values.map(normalize).filter(Boolean) : [];
}

function buildSnapshot(document) {
    const manualIps = readTargets(document?.manualIps, normalizePublicIp);
    const restoredTargets = new Set(readTargets(document?.restoredTargets, normalizeTarget));
    const excludedIps = new Set([...SUSPECTED_AUTOMATION_IPS, ...manualIps]);

    for (const [cidr, addresses] of crawlerRanges) {
        if (restoredTargets.has(cidr)) continue;
        for (const ip of addresses) excludedIps.add(ip);
    }
    for (const target of restoredTargets) excludedIps.delete(target);

    const targets = new Set([
        ...KNOWN_CRAWLER_CIDRS,
        ...SUSPECTED_AUTOMATION_IPS,
        ...manualIps,
        ...restoredTargets,
    ]);

    function kindFor(target) {
        if (crawlerRanges.has(target) || crawlerIps.has(target)) return "known-crawler";
        if (suspectedIps.has(target)) return "suspected-automation";
        return targets.has(target) ? "manual" : null;
    }

    return {
        entries: [...targets].map((target) => ({
            target,
            kind: kindFor(target),
            excluded: crawlerRanges.has(target) ? !restoredTargets.has(target) : excludedIps.has(target),
        })),
        excludedIps: [...excludedIps],
        classify(ip) {
            return kindFor(normalizePublicIp(ip));
        },
    };
}

export function createAnalyticsBotExclusions(db, { now = Date.now } = {}) {
    const settings = db.collection("analyticsSettings");
    const filter = { _id: "crawlerExclusions" };
    let cached;
    let expiresAt = 0;
    let pending;

    function ensureDocument() {
        return settings.updateOne(filter, {
            $setOnInsert: {
                knownCrawlerCidrs: KNOWN_CRAWLER_CIDRS,
                suspectedAutomationIps: SUSPECTED_AUTOMATION_IPS,
                manualIps: [],
                restoredTargets: [],
            },
        }, { upsert: true, maxTimeMS });
    }

    function get() {
        if (cached && now() < expiresAt) return Promise.resolve(cached);
        if (!pending) {
            const request = settings.findOne(filter, {
                projection: { manualIps: 1, restoredTargets: 1 },
                maxTimeMS,
            }).then((document) => {
                if (pending !== request) return get();
                cached = buildSnapshot(document);
                expiresAt = now() + cacheMs;
                return cached;
            }).finally(() => {
                if (pending === request) pending = undefined;
            });
            pending = request;
        }
        return pending;
    }

    async function setExcluded(value, excluded) {
        const target = normalizeTarget(value);
        if (!target || typeof excluded !== "boolean") return null;

        await ensureDocument();
        const update = excluded
            ? { $pull: { restoredTargets: target } }
            : { $addToSet: { restoredTargets: target } };

        // An explicit address exclusion can also apply when its enclosing CIDR is disabled.
        if (excluded && !crawlerRanges.has(target) && !suspectedIps.has(target)) {
            update.$addToSet = { manualIps: target };
        }
        await settings.updateOne(filter, update, { maxTimeMS });
        expiresAt = 0;
        pending = undefined;
        return target;
    }

    return { ensureDocument, get, setExcluded };
}
