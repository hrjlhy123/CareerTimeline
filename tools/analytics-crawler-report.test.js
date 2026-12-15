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

test("All totals, charts and rankings enforce the cutoff before applying crawler exclusions", async () => {
    let pipeline;
    const project = { name: "Example", year: 2026 };
    const sources = [{ source: "resume", views: 23 }];
    let rows = [{ totals: [{ visits: 16, projectViews: 23 }], projects: [{ _id: project, views: 23, sources }] }];
    const db = {
        collection: (name) => ({
            collectionName: name,
            aggregate: (stages) => {
                pipeline = stages;
                return { toArray: async () => rows };
            },
        }),
    };
    const time = new Date("2026-12-08T12:00:00Z");
    const cutoff = new Date("2026-12-04T13:00:00Z");
    const store = createAnalyticsStore(db, "projects", () => time.getTime());
    const excluded = ["66.249.70.68"];
    assert.deepEqual(await store.allTimeStats(excluded), {
        start: cutoff.toISOString(), visits: 16, projectViews: 23, projects: [{ ...project, views: 23, sources }],
    });
    const window = { $gte: cutoff, $lte: time };
    assert.deepEqual(pipeline[0].$match.bucket, window);
    const history = pipeline.find((stage) => stage.$unionWith?.coll === "analyticsVisitorHistory").$unionWith;
    assert.deepEqual(history.pipeline[0].$match, {
        ip: { $in: excluded }, seenAt: window, countingMode: { $ne: "ip-interval" },
    });
    const projects = pipeline.find((stage) => stage.$unionWith?.coll === "analyticsProjectViews").$unionWith;
    assert.deepEqual(projects.pipeline.slice(0, 2), pipeline.slice(0, 2));
    assert.deepEqual(projects.pipeline[3].$group._id, { interval: null, projectId: "$_id.projectId", ipHash: "$_id.ipHash" });
    const { totals, projects: ranking } = pipeline.at(-1).$facet;
    assert.deepEqual(totals[0].$group._id, {
        interval: null, type: "$_id.type", ipHash: { $ifNull: ["$_id.ipHash", null] },
    });
    assert.deepEqual(ranking[0], { $match: { "_id.type": "project" } });

    rows = [];
    for (const period of ["hour", "day", "week", "month"]) {
        const chart = await store.chartStats(period, "Asia/Tokyo", excluded, {
            start: null, end: time.toISOString(), asOf: time.toISOString(),
        });
        assert.equal(chart.start, cutoff.toISOString());
        assert.deepEqual(pipeline[0].$match.bucket, window);
        assert.equal(pipeline.at(-3).$group._id.interval.$max[0].getTime(), cutoff.getTime());
        assert.deepEqual(pipeline.find((stage) => stage.$unionWith?.coll === "analyticsVisitorHistory")
            .$unionWith.pipeline[0].$match.seenAt, window);
    }

    await store.stats("day", "UTC", excluded, { allTime: true });
    assert.equal(pipeline[0].$match.bucket.$gte.getTime(), cutoff.getTime());
    await store.stats("day", "UTC", excluded);
    assert(pipeline[0].$match.bucket.$gte < cutoff);
});

test("December 2026 monthly totals, ranking and daily chart start at the cutoff", async () => {
    const pipelines = [];
    const store = createAnalyticsStore({
        collection: (name) => ({
            collectionName: name,
            aggregate(stages) {
                pipelines.push(stages);
                return { toArray: async () => [] };
            },
        }),
    }, "projects", () => Date.parse("2027-01-07T00:00:00Z"));
    const timezone = "America/New_York";
    const cutoff = new Date("2026-12-04T13:00:00Z");
    const december = "2026-12-01T05:00:00Z";
    const january = "2027-01-01T05:00:00Z";
    const asOf = "2027-01-07T00:00:00Z";

    await store.stats("month", timezone, [], { summaryOffset: 1 });
    const [report] = pipelines;
    assert.deepEqual(report[1].$match.$expr.$and.at(-1), { $or: [
        { $lt: ["$bucket", { $dateTrunc: { date: cutoff, unit: "month", timezone } }] },
        { $gte: ["$bucket", cutoff] },
    ] });
    assert.deepEqual(report.find(({ $unionWith }) => $unionWith).$unionWith.pipeline.slice(0, 2), report.slice(0, 2));

    const chart = await store.chartStats("month", timezone, [], { start: december, end: january, asOf });
    assert.equal(chart.start, cutoff.toISOString());
    assert.equal(chart.partialStart, true);
    const [, decemberChart] = pipelines;
    assert.deepEqual(decemberChart[0].$match.bucket.$gte, cutoff);
    assert.deepEqual(decemberChart.find(({ $facet }) => $facet).$facet.series[0].$group._id.interval, {
        $max: [cutoff, { $dateTrunc: { date: "$bucket", unit: "day", timezone } }],
    });
    const { $max: [first, { $dateAdd }] } = decemberChart.at(-1).$set.bucketStarts.$map.in;
    assert.equal(first.getTime(), cutoff.getTime());
    assert.deepEqual($dateAdd.startDate, { $dateTrunc: { date: cutoff, unit: "day", timezone } });

    const november = "2026-11-01T04:00:00Z";
    const earlier = await store.chartStats("month", timezone, [], { start: november, end: december, asOf });
    assert.equal(earlier.start, november);
    const next = await store.chartStats("month", timezone, [], { start: january, end: "2027-02-01T05:00:00Z", asOf });
    assert.equal(next.start, january);
});
