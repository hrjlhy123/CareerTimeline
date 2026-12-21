import { PAR_SEEKER_LEGACY_NAME, PAR_SEEKER_NAME } from "./project-preview.js";

export class ProjectRequestError extends Error {
    constructor(code, message, { retryable = false, retryAfterMs } = {}) {
        super(message);
        this.name = "ProjectRequestError";
        this.code = code;
        this.retryable = retryable;
        if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
    }
}

export function normalizeArchitecture(architecture) {
    if (!architecture) {
        return {
            architectureAvailable: false,
            architecturePreviewAvailable: false,
            architectureMermaidPreview: "",
            frontendSummary: "",
            backendSummary: "",
            dataSummary: "",
            skipReason: "No architecture record found",
            containsWebGPU: false,
            containsAI: false,
            containsExternalService: false,
            externalCategories: [],
        };
    }

    const preview = String(
        architecture.architectureMermaidPreview || architecture.mermaidPreview ||
        architecture.architecture?.preview?.mermaid || ""
    );
    const full = String(
        architecture.fullArchitectureMermaid || architecture.architectureMermaid ||
        architecture.mermaid || architecture.architecture?.mermaid || ""
    );
    const background = preview || full;

    return {
        architectureAvailable:
            architecture.architectureAvailable !== false &&
            architecture.architectureStatus !== "skipped" && Boolean(background.trim()),
        architecturePreviewAvailable: Boolean(preview.trim()),
        architectureStatus: architecture.architectureStatus || "",
        architectureStyle: architecture.architectureStyle || "",
        architectureKind: architecture.architectureKind || "",
        architecturePriority: architecture.architecturePriority || "",
        architectureConfidence: architecture.architectureConfidence || "",
        architectureSummary: String(architecture.architectureSummary || ""),
        recruiterTakeaway: String(architecture.recruiterTakeaway || ""),
        frontendSummary: String(architecture.frontendSummary || architecture.frontEnd?.summary || ""),
        backendSummary: String(architecture.backendSummary || architecture.backEnd?.summary || ""),
        dataSummary: String(architecture.dataSummary || architecture.dataAndStorage?.summary || ""),
        skipReason: String(architecture.skipReason || ""),
        architectureMermaidPreview: background,
        // Consumers use the preview as the full-diagram fallback when omitted.
        ...(full && full !== background ? { fullArchitectureMermaid: full } : {}),
        containsWebGPU: Boolean(architecture.containsWebGPU),
        containsAI: Boolean(architecture.containsAI),
        containsExternalService: Boolean(architecture.containsExternalService),
        externalCategories: Array.isArray(architecture.externalCategories) ? architecture.externalCategories : [],
    };
}

function normalizeDashboard(dashboard) {
    return {
        description: String(dashboard?.description || ""),
        complexity: Number(dashboard?.complexity) || 0,
        ownership: Number(dashboard?.ownership) || 0,
        impact: Number(dashboard?.impact) || 0,
    };
}

function dashboardKey({ year, name }) {
    // The title can change while the project's dashboard and architecture keep their existing key.
    return `${year}::${name === PAR_SEEKER_NAME ? PAR_SEEKER_LEGACY_NAME : name}`;
}

// The homepage needs only these public fields to display and open a project.
// Share this query with the WebSocket loader, including in-flight reads.
export function createProjectListService(db, {
    collectionName = "projects",
    maxTimeMS = 5000,
} = {}) {
    return createProjectService((year) => db.collection(collectionName)
        .find(year === null ? {} : { year }, { maxTimeMS })
        .project({ _id: 0, name: 1, URLs: 1, year: 1, subtitleTags: 1 })
        .toArray());
}

export function createProjectLoader(db, {
    collectionName = "projects",
    dashboardCollectionName = "dashboards",
    architectureCollectionName = "projectArchitectures",
    maxTimeMS = 5000,
    getProjectList = createProjectListService(db, { collectionName, maxTimeMS }),
} = {}) {
    return async function loadProjects(year) {
        const projects = await getProjectList(year);
        if (!projects.length) return [];
        const keys = projects.map(dashboardKey);
        // Keep this project's global concurrency slot until both queries have
        // settled, even when one collection fails before the other finishes.
        const results = await Promise.allSettled([
            Promise.resolve().then(() => db.collection(dashboardCollectionName)
                .find({ dashboardKey: { $in: keys } }, { maxTimeMS })
                .project({ _id: 0, dashboardKey: 1, description: 1, complexity: 1, ownership: 1, impact: 1 })
                .toArray()),
            Promise.resolve().then(() => db.collection(architectureCollectionName)
                .find({ "projectRef.dashboardKey": { $in: keys } }, { maxTimeMS })
                .project({
                    _id: 0, "projectRef.dashboardKey": 1,
                    architectureAvailable: 1, architecturePreviewAvailable: 1,
                    architectureStatus: 1, architectureStyle: 1, architectureKind: 1,
                    architecturePriority: 1, architectureConfidence: 1,
                    architectureSummary: 1, recruiterTakeaway: 1,
                    frontendSummary: 1, backendSummary: 1, dataSummary: 1, skipReason: 1,
                    architectureMermaidPreview: 1, mermaidPreview: 1,
                    "architecture.preview.mermaid": 1,
                    fullArchitectureMermaid: 1, architectureMermaid: 1, mermaid: 1,
                    "architecture.mermaid": 1,
                    containsWebGPU: 1, containsAI: 1, containsExternalService: 1, externalCategories: 1,
                    "frontEnd.summary": 1, "backEnd.summary": 1, "dataAndStorage.summary": 1,
                })
                .toArray()),
        ]);
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
        const [dashboards, architectures] = results.map((result) => result.value);
        const dashboardMap = new Map(dashboards.map((item) => [item.dashboardKey, item]));
        const architectureMap = new Map(architectures
            .filter((item) => item.projectRef?.dashboardKey)
            .map((item) => [item.projectRef.dashboardKey, item]));

        return projects.map((project) => {
            const key = dashboardKey(project);
            return {
                ...project,
                dashboardKey: key,
                dashboard: normalizeDashboard(dashboardMap.get(key)),
                architecture: normalizeArchitecture(architectureMap.get(key)),
            };
        });
    };
}

// A small, expiring cache also shares simultaneous requests for the same year.
// Unique loads are bounded globally; callers retry instead of building an
// unbounded queue of database work while MongoDB is slow or unavailable.
export function createProjectService(loadProjects, {
    maxConcurrent = 8,
    cacheTtlMs = 5000,
    maxCacheEntries = 16,
    now = Date.now,
} = {}) {
    const cache = new Map();
    const pending = new Map();
    let active = 0;

    return async function getProjects(year) {
        const key = year ?? "all";
        const cached = cache.get(key);
        if (cached?.expiresAt > now()) return cached.data;
        if (pending.has(key)) return pending.get(key);
        if (active >= maxConcurrent) {
            throw new ProjectRequestError("SERVER_BUSY", "Project data is busy. Please retry shortly.", {
                retryable: true, retryAfterMs: 500,
            });
        }

        active++;
        const request = Promise.resolve().then(() => loadProjects(year)).then((data) => {
            cache.delete(key);
            if (cache.size >= maxCacheEntries) cache.delete(cache.keys().next().value);
            cache.set(key, { data, expiresAt: now() + cacheTtlMs });
            return data;
        }).catch((error) => {
            if (error instanceof ProjectRequestError) throw error;
            throw new ProjectRequestError("DATABASE_UNAVAILABLE", "Project data is temporarily unavailable.", {
                retryable: true, retryAfterMs: 1000,
            });
        }).finally(() => {
            active--;
            pending.delete(key);
        });
        pending.set(key, request);
        return request;
    };
}
