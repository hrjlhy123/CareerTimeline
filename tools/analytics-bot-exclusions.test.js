import assert from "node:assert/strict";
import test from "node:test";
import {
    createAnalyticsBotExclusions,
    expandCrawlerCidrs,
    KNOWN_CRAWLER_CIDRS,
    SUSPECTED_AUTOMATION_IPS,
} from "./analytics-bot-exclusions.js";

function createSettingsDb() {
    let document;
    let readCount = 0;

    const db = {
        collection(name) {
            assert.equal(name, "analyticsSettings");
            return {
                async findOne(filter) {
                    assert.deepEqual(filter, { _id: "crawlerExclusions" });
                    readCount++;
                    return structuredClone(document);
                },
                async updateOne(filter, update, options) {
                    assert.deepEqual(filter, { _id: "crawlerExclusions" });
                    if (!document && options.upsert) {
                        document = { ...filter, ...structuredClone(update.$setOnInsert) };
                    }
                    if (!document) return;

                    for (const [field, value] of Object.entries(update.$addToSet ?? {})) {
                        document[field] = [...new Set([...(document[field] ?? []), value])];
                    }
                    for (const [field, value] of Object.entries(update.$pull ?? {})) {
                        document[field] = document[field]?.filter((entry) => entry !== value);
                    }
                },
            };
        },
    };
    return { db, readDocument: () => structuredClone(document), countReads: () => readCount };
}

test("defaults exclude exactly the published ranges and listed suspected automation addresses", async () => {
    const { db, readDocument } = createSettingsDb();
    const settings = createAnalyticsBotExclusions(db);
    await settings.ensureDocument();

    assert.deepEqual(readDocument(), {
        _id: "crawlerExclusions",
        knownCrawlerCidrs: KNOWN_CRAWLER_CIDRS,
        suspectedAutomationIps: SUSPECTED_AUTOMATION_IPS,
        manualIps: [],
        restoredTargets: [],
    });

    const snapshot = await settings.get();
    const crawlerIps = expandCrawlerCidrs();
    assert.equal(new Set(crawlerIps).size, 576);
    assert.deepEqual(new Set(snapshot.excludedIps), new Set([...crawlerIps, ...SUSPECTED_AUTOMATION_IPS]));
    for (const ip of ["66.249.70.64", "66.249.70.95", "66.249.70.128", "52.167.144.255", "40.77.167.0"]) {
        assert.equal(snapshot.classify(ip), "known-crawler");
    }
    for (const ip of SUSPECTED_AUTOMATION_IPS) {
        assert.equal(snapshot.classify(ip), "suspected-automation");
    }
    for (const ip of ["66.249.70.63", "66.249.70.96", "135.232.20.18", "72.152.84.14"]) {
        assert.equal(snapshot.classify(ip), null);
        assert.equal(snapshot.excludedIps.includes(ip), false);
    }
});

test("restoring an exact crawler IP overrides the range and persists alongside manual rules", async () => {
    const { db, readDocument } = createSettingsDb();
    const settings = createAnalyticsBotExclusions(db);
    await Promise.all([
        settings.setExcluded("66.249.70.68", false),
        settings.setExcluded(" 2606:4700:0:0:0:0:0:1111 ", true),
        settings.setExcluded("74.179.68.123", false),
    ]);

    const snapshot = await createAnalyticsBotExclusions(db).get();
    for (const [target, kind, excluded] of [
        ["66.249.70.68", "known-crawler", false],
        ["74.179.68.123", "suspected-automation", false],
        ["2606:4700::1111", "manual", true],
    ]) {
        assert.deepEqual(snapshot.entries.find((entry) => entry.target === target), { target, kind, excluded });
        assert.equal(snapshot.classify(target), kind);
        assert.equal(snapshot.excludedIps.includes(target), excluded);
    }
    assert.equal(snapshot.excludedIps.includes("66.249.70.69"), true);

    assert.equal(await settings.setExcluded("2606:4700::1111", false), "2606:4700::1111");
    await settings.ensureDocument();
    assert.deepEqual(readDocument().manualIps, ["2606:4700::1111"]);
    assert.equal((await settings.get()).excludedIps.includes("2606:4700::1111"), false);
});

test("fixed ranges can be restored and exact addresses can still be excluded individually", async () => {
    const { db } = createSettingsDb();
    const settings = createAnalyticsBotExclusions(db);
    await settings.setExcluded("52.167.144.0/24", false);
    await settings.setExcluded("52.167.144.161", true);
    const snapshot = await settings.get();

    assert.equal(snapshot.excludedIps.includes("52.167.144.161"), true);
    assert.equal(snapshot.excludedIps.includes("52.167.144.189"), false);
    assert.deepEqual(snapshot.entries.find(({ target }) => target === "52.167.144.0/24"), {
        target: "52.167.144.0/24",
        kind: "known-crawler",
        excluded: false,
    });
    await settings.setExcluded("52.167.144.0/24", true);
    assert.equal((await settings.get()).excludedIps.includes("52.167.144.189"), true);
});

test("accepts canonical public addresses and rejects private addresses and arbitrary CIDRs", async () => {
    const { db, countReads } = createSettingsDb();
    let now = 0;
    const settings = createAnalyticsBotExclusions(db, { now: () => now });
    for (const target of ["8.8.8.0/24", "66.249.70.0/24", "10.0.0.1", "fc00::1", "8.8.8.8:80", null]) {
        assert.equal(await settings.setExcluded(target, true), null);
    }
    assert.equal(await settings.setExcluded("::ffff:8.8.8.8", true), "8.8.8.8");
    await Promise.all([settings.get(), settings.get()]);
    assert.equal(countReads(), 1);
    assert.equal((await settings.get()).classify("::ffff:8.8.8.8"), "manual");

    await settings.setExcluded("8.8.8.8", false);
    assert.equal((await settings.get()).excludedIps.includes("8.8.8.8"), false);
    assert.equal(countReads(), 2);
    now += 10_000;
    await settings.get();
    assert.equal(countReads(), 3);
});
