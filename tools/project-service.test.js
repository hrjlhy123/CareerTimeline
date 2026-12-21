import test from "node:test";
import assert from "node:assert/strict";
import { createProjectListService, createProjectLoader, createProjectService, normalizeArchitecture } from "./project-service.js";
import { PAR_SEEKER_LEGACY_NAME, PAR_SEEKER_NAME } from "./project-preview.js";

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

test("architecture responses retain old database formats without duplicate diagram fields", () => {
    const preview = "flowchart LR; A-->B";
    const full = "flowchart LR; A-->B-->C";
    const legacy = normalizeArchitecture({ mermaidPreview: preview, architecture: { mermaid: full } });
    assert.equal(legacy.architectureMermaidPreview, preview);
    assert.equal(legacy.fullArchitectureMermaid, full);
    for (const alias of ["mermaidPreview", "mermaid", "architectureMermaid", "preview"]) {
        assert.equal(Object.hasOwn(legacy, alias), false);
    }
    const same = normalizeArchitecture({ architectureMermaidPreview: preview, fullArchitectureMermaid: preview });
    assert.equal(same.architectureMermaidPreview, preview);
    assert.equal(Object.hasOwn(same, "fullArchitectureMermaid"), false);
    const fullOnly = normalizeArchitecture({ fullArchitectureMermaid: full });
    assert.equal(fullOnly.architectureMermaidPreview, full);
    assert.equal(Object.hasOwn(fullOnly, "fullArchitectureMermaid"), false);
    assert.equal(normalizeArchitecture(null).architectureAvailable, false);
});

test("an empty project year stops before dashboard and architecture queries", async () => {
    const collections = [];
    const db = { collection(name) {
        collections.push(name);
        return { find(query, options) {
            assert.deepEqual(query, { year: 2026 });
            assert.equal(options.maxTimeMS, 5000);
            return { project: () => ({ toArray: async () => [] }) };
        } };
    } };
    assert.deepEqual(await createProjectLoader(db)(2026), []);
    assert.deepEqual(collections, ["projects"]);
});

test("the first list and full socket response share a read without waiting for dashboard or architecture data", async () => {
    const list = deferred();
    const details = deferred();
    const reads = [];
    const db = { collection(name) {
        return { find(query) {
            reads.push(name);
            return { project(fields) {
                if (name !== "portfolio") return { toArray: () => details.promise };
                assert.deepEqual(query, {});
                assert.deepEqual(fields, { _id: 0, name: 1, URLs: 1, year: 1, subtitleTags: 1 });
                return { toArray: () => list.promise };
            } };
        } };
    } };
    const getProjectList = createProjectListService(db, { collectionName: "portfolio" });
    const loadProjects = createProjectLoader(db, { getProjectList });
    const early = getProjectList(null);
    const full = loadProjects(null);
    const project = { name: "Example", year: 2026, URLs: ["/demo"], subtitleTags: ["WebGPU"] };
    list.resolve([project]);
    assert.deepEqual(await early, [project]);
    details.resolve([]);
    assert.equal((await full)[0].dashboardKey, "2026::Example");
    assert.deepEqual(await getProjectList(null), [project]);
    assert.deepEqual(reads, ["portfolio", "dashboards", "projectArchitectures"]);
});

test("the loader projects canonical full diagrams and joins matching project records", async () => {
    const records = {
        projects: [
            { year: 2025, name: "Sample", URLs: ["https://example.com"], subtitleTags: ["WebGPU", "COLLADA"] },
            { year: 2025, name: "Older project", URLs: [] },
        ],
        dashboards: [{ dashboardKey: "2025::Sample", description: "A project", complexity: 50 }],
        projectArchitectures: [{ projectRef: { dashboardKey: "2025::Sample" }, fullArchitectureMermaid: "graph LR; A-->B" }],
    };
    const projections = {};
    const db = { collection(name) { return {
        find: () => ({ project(projection) {
            projections[name] = projection;
            return { toArray: async () => records[name] };
        } }),
    }; } };
    const result = await createProjectLoader(db)(null);
    assert.equal(projections.projects.subtitleTags, 1);
    assert.equal(projections.projectArchitectures.fullArchitectureMermaid, 1);
    assert.deepEqual(result[0].subtitleTags, ["WebGPU", "COLLADA"]);
    assert.equal(Object.hasOwn(result[1], "subtitleTags"), false);
    assert.equal(result[0].dashboard.description, "A project");
    assert.equal(result[0].architecture.architectureMermaidPreview, "graph LR; A-->B");
});

test("renaming Par Seeker preserves its existing dashboard and architecture key", async () => {
    const dashboardKey = `2026::${PAR_SEEKER_LEGACY_NAME}`;
    const records = {
        projects: [{ year: 2026, name: PAR_SEEKER_NAME }],
        dashboards: [{ dashboardKey, impact: 75 }],
        projectArchitectures: [{ projectRef: { dashboardKey }, mermaid: "graph LR; A-->B" }],
    };
    const db = { collection(name) { return {
        find(query) {
            if (name !== "projects") {
                const field = name === "dashboards" ? "dashboardKey" : "projectRef.dashboardKey";
                assert.deepEqual(query[field], { $in: [dashboardKey] });
            }
            return { project: () => ({ toArray: async () => records[name] }) };
        },
    }; } };
    const [project] = await createProjectLoader(db)(2026);
    assert.equal(project.name, PAR_SEEKER_NAME);
    assert.equal(project.dashboardKey, dashboardKey);
    assert.equal(project.dashboard.impact, 75);
    assert.equal(project.architecture.architectureAvailable, true);
});

test("concurrent same-year loads share work and cached data expires", async () => {
    let calls = 0;
    let clock = 0;
    const gate = deferred();
    const service = createProjectService(async () => { calls++; return gate.promise; }, { now: () => clock });
    const first = service(2025);
    const second = service(2025);
    await Promise.resolve();
    assert.equal(calls, 1);
    gate.resolve([{ name: "Shared" }]);
    assert.deepEqual(await first, await second);
    await service(2025);
    assert.equal(calls, 1);
    clock = 5001;
    await service(2025);
    assert.equal(calls, 2);
});

test("different-year load capacity is bounded and released after both success and failure", async () => {
    const gate = deferred();
    const service = createProjectService(() => gate.promise, { maxConcurrent: 1 });
    const first = service(2025);
    await assert.rejects(service(2024), { code: "SERVER_BUSY", retryable: true });
    gate.reject(new Error("private database detail"));
    await assert.rejects(first, (error) => {
        assert.equal(error.code, "DATABASE_UNAVAILABLE");
        assert(!error.message.includes("private"));
        return true;
    });
    const healthy = createProjectService(async (year) => [year], { maxConcurrent: 1 });
    assert.deepEqual(await healthy(2025), [2025]);
    assert.deepEqual(await healthy(2024), [2024]);
    // The failed service must release capacity rather than remain SERVER_BUSY.
    await assert.rejects(service(2024), { code: "DATABASE_UNAVAILABLE" });
});

for (const synchronous of [false, true]) {
test(`a ${synchronous ? "synchronous" : "rejected"} collection failure holds the global slot until its sibling settles`, async () => {
    const sibling = deferred();
    let architectureQueries = 0;
    let queriesStarted;
    const started = new Promise((resolve) => { queriesStarted = resolve; });
    const db = { collection(name) { return {
        find(query) { return { project() { return {
            toArray() {
                if (name === "projects") return Promise.resolve([{ year: query.year, name: "Example" }]);
                if (name === "dashboards") {
                    if (synchronous) throw new Error("fixture synchronous collection failure");
                    return Promise.reject(new Error("fixture collection failure"));
                }
                architectureQueries++;
                queriesStarted();
                return sibling.promise;
            },
        }; } }; },
    }; } };
    const service = createProjectService(createProjectLoader(db), { maxConcurrent: 1 });
    let finished = false;
    const first = service(2025);
    const rejection = assert.rejects(first, { code: "DATABASE_UNAVAILABLE" });
    first.then(() => { finished = true; }, () => { finished = true; });
    await started;
    await new Promise(setImmediate);
    assert.equal(finished, false, "One failed collection must not release a still-running batch");
    await assert.rejects(service(2024), { code: "SERVER_BUSY" });
    assert.equal(architectureQueries, 1);
    sibling.resolve([]);
    await rejection;
    await assert.rejects(service(2024), { code: "DATABASE_UNAVAILABLE" });
    assert.equal(architectureQueries, 2, "Capacity is released once both sibling queries settle");
});
}
