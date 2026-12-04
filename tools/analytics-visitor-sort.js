const defaultOrder = { visits: -1, lastSeenAt: -1, _id: 1 };

export const visitorDeviceLabels = new Map([
    ["desktop", "Desktop"], ["mobile", "Mobile"], ["tablet", "Tablet"], ["unknown", "Unknown"],
]);

function paddedAddressParts(parts, width) {
    return { $reduce: {
        input: parts,
        initialValue: "",
        in: { $concat: ["$$value", { $substrBytes: [
            { $concat: ["0".repeat(width), "$$this"] }, { $strLenBytes: "$$this" }, width,
        ] }] },
    } };
}

function addressParts(input) {
    return { $filter: { input: { $split: [{ $ifNull: [input, ""] }, ":"] }, cond: { $ne: ["$$this", ""] } } };
}

function ipSortValue() {
    // Fixed-width octets or hextets preserve numeric order under binary comparison.
    const ip = { $ifNull: ["$_id", ""] };
    return { $cond: [
        { $eq: [{ $indexOfBytes: [ip, ":"] }, -1] },
        { $concat: ["4", paddedAddressParts({ $split: [ip, "."] }, 3)] },
        { $let: { vars: { halves: { $split: [{ $toLower: ip }, "::"] } }, in: {
            $let: {
                vars: {
                    head: addressParts({ $arrayElemAt: ["$$halves", 0] }),
                    tail: addressParts({ $arrayElemAt: ["$$halves", 1] }),
                },
                in: { $concat: [
                    "6", paddedAddressParts("$$head", 4),
                    { $substrBytes: ["0".repeat(32), 0, { $max: [0, { $subtract: [
                        32, { $multiply: [4, { $add: [{ $size: "$$head" }, { $size: "$$tail" }] }] },
                    ] }] }] },
                    paddedAddressParts("$$tail", 4),
                ] },
            },
        } } },
    ] };
}

function locationSortValue() {
    return { $let: {
        vars: { city: { $ifNull: ["$location.city", ""] }, country: { $ifNull: ["$location.country", ""] } },
        in: { $switch: { branches: [
            { case: { $eq: ["$$city", ""] }, then: { $cond: [{ $eq: ["$$country", ""] }, "Unknown", "$$country"] } },
            { case: { $in: ["$$country", ["", "$$city"]] }, then: "$$city" },
        ], default: { $concat: ["$$city", ", ", "$$country"] } } },
    } };
}

function devicesSortValue() {
    const known = [...visitorDeviceLabels.keys()].filter((key) => key !== "unknown");
    const devices = { $ifNull: ["$devices", []] };
    const labels = known.map((key) => ({ $cond: [{ $in: [key, devices] }, visitorDeviceLabels.get(key), ""] }));
    labels.push({ $cond: [
        { $or: [{ $eq: [{ $size: devices }, 0] }, { $not: [{ $setIsSubset: [devices, known] }] }] }, "Unknown", "",
    ] });
    return { $concat: labels };
}

const sorts = new Map([
    ["ip", () => ({ values: { sortValue: ipSortValue() } })],
    ["location", () => ({ alphabetic: true, values: { sortValue: locationSortValue() } })],
    ["visits", (direction) => ({ order: { ...defaultOrder, visits: direction } })],
    ["devices", () => ({ alphabetic: true, values: { sortValue: devicesSortValue() } })],
    ["activeTime", (direction) => ({
        values: { missing: { $eq: ["$timedVisits", 0] } },
        order: { missing: 1, activeSeconds: direction, _id: 1 },
    })],
    ["lastSeen", (direction) => ({
        values: { missing: { $eq: [{ $ifNull: ["$lastSeenAt", null] }, null] } },
        order: { missing: 1, lastSeenAt: direction, _id: 1 },
    })],
    ["source", (direction) => ({
        alphabetic: true,
        values: {
            sortValue: { $ifNull: ["$lastArrival.sourceDomain", "Direct"] },
            entryOrder: { $cond: [
                { $eq: [{ $type: "$lastArrival.entryProject" }, "null"] }, "Homepage",
                { $ifNull: ["$lastArrival.entryProject", "—"] },
            ] },
        },
        order: { sortValue: direction, entryOrder: direction, _id: 1 },
    })],
    ["access", (_direction, currentIp) => ({ alphabetic: true, values: {
        sortValue: { $cond: ["$blocked", "Blocked", { $cond: [
            { $eq: ["$_id", { $literal: currentIp }] }, "Your IP", "Allowed",
        ] }] },
    } })],
]);

export function isVisitorSort(sort, direction) {
    return sorts.has(sort) && (direction === "asc" || direction === "desc");
}

export function visitorOrdering({ sort, direction }, currentIp = null) {
    if (!sort) return { stages: [], order: defaultOrder, options: {} };
    const sign = direction === "asc" ? 1 : -1;
    const { values, order = { sortValue: sign, _id: 1 }, alphabetic } = sorts.get(sort)(sign, currentIp);
    const collation = alphabetic ? { locale: "en", strength: 2 } : sort === "ip" ? { locale: "simple" } : null;
    return {
        stages: values ? [{ $set: values }] : [],
        order,
        options: collation ? { collation } : {},
    };
}
