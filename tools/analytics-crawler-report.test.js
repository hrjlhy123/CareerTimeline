import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAnalyticsStore } from "./analytics-store.js";

test("analytics applies crawler exclusions before interval grouping and corrects only legacy site visits", async () => {
    const pipelines = [];
    const db = {
        collection: (name) => ({
            collectionName: name,
            aggregate: (pipeline) => {
                assert.equal(name, "analyticsHourly");
                pipelines.push(pipeline);
                return { toArray: async () => [] };
            },
        }),
    };
    const store = createAnalyticsStore(db, "projects", () => Date.UTC(2026, 11, 8));
    const excluded = ["66.249.70.68", "2606:4700::1"];
    await store.stats("day", "Asia/Kolkata", excluded);
    await store.stats("day", "Asia/Kolkata", excluded.slice(1));
    await store.stats("day", "Asia/Kolkata");

    for (const [index, ips] of [excluded, excluded.slice(1)].entries()) {
        const pipeline = pipelines[index];
        const hashFilter = { $match: {
            "_id.ipHash": { $nin: ips.map((ip) => createHash("sha256").update(ip).digest("hex")) },
        } };
        assert.deepEqual(pipeline[2], hashFilter);
        const history = pipeline[3].$unionWith;
        assert.equal(history.coll, "analyticsVisitorHistory");
        assert.deepEqual(history.pipeline[0].$match, {
            ip: { $in: ips },
            seenAt: pipeline[0].$match.bucket,
            countingMode: { $ne: "ip-interval" },
        });
        assert.deepEqual(history.pipeline[1].$group, {
            _id: { $dateTrunc: { date: "$seenAt", unit: "hour", timezone: "UTC" } },
            count: { $sum: -1 },
        });
        assert.deepEqual(history.pipeline[2].$project._id, { bucket: "$_id", type: { $literal: "visit" } });
        assert.deepEqual(history.pipeline.slice(3), pipeline.slice(0, 2));
        assert.equal(pipeline[4].$group._id, "$_id");
        assert.deepEqual(pipeline[4].$group.count, { $sum: "$count" });
        assert.deepEqual(pipeline[5].$set.count, { $max: [0, "$count"] });
        const projectViews = pipeline[6].$unionWith;
        assert.equal(projectViews.coll, "analyticsProjectViews");
        assert.deepEqual(projectViews.pipeline[2], hashFilter);
        assert.equal(projectViews.pipeline[4].$group._id.interval.$dateTrunc.timezone, "Asia/Kolkata");
    }
    assert.equal(pipelines[2][2].$unionWith.coll, "analyticsProjectViews");
});
