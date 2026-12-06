import { normalizePublicIp } from "./analytics-client-ip.js";

const documentId = "ownerIps";
const cacheMs = 10_000;
const maxTimeMS = 2000;

export function createAnalyticsOwnerIps(db, { now = Date.now } = {}) {
    const settings = db.collection("analyticsSettings");
    const filter = { _id: documentId };
    let cached = [];
    let expiresAt = 0;
    let pending;

    function list() {
        if (now() < expiresAt) return Promise.resolve(cached);
        if (!pending) {
            const request = settings.findOne(filter, { projection: { ips: 1 }, maxTimeMS }).then((document) => {
                if (pending !== request) return list();
                const ips = Array.isArray(document?.ips) ? document.ips : [];
                cached = [...new Set(ips.map(normalizePublicIp).filter(Boolean))].sort();
                expiresAt = now() + cacheMs;
                return cached;
            }).finally(() => {
                if (pending === request) pending = undefined;
            });
            pending = request;
        }
        return pending;
    }

    return {
        ensureDocument() {
            return settings.updateOne(filter, { $setOnInsert: { ips: [] } }, { upsert: true, maxTimeMS });
        },
        list,
        async setExcluded(ip, excluded) {
            if (!ip || normalizePublicIp(ip) !== ip) throw new TypeError("Expected a canonical public IP address.");
            if (excluded) {
                await settings.updateOne(filter, { $addToSet: { ips: ip } }, { upsert: true, maxTimeMS });
            } else {
                // Database edits may include an equivalent IPv6 spelling.
                const document = await settings.findOne(filter, { projection: { ips: 1 }, maxTimeMS });
                const aliases = Array.isArray(document?.ips) ? document.ips.filter((entry) => normalizePublicIp(entry) === ip) : [];
                await settings.updateOne(filter, { $pull: { ips: { $in: [ip, ...aliases] } } }, { maxTimeMS });
            }
            expiresAt = 0;
            pending = undefined;
        },
    };
}
