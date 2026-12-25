export const DEFAULT_PORTFOLIO_URL = "https://www.hrjlhy.com/index_old.html";
export const PAR_SEEKER_NAME = "Par Seeker — Social Golf Platform";
export const PAR_SEEKER_LEGACY_NAME = "Par Seeker (mobile)";
const parSeekerSlugs = new Set(["Par Seeker", PAR_SEEKER_LEGACY_NAME, PAR_SEEKER_NAME].map(projectSlug));

function getPreviewBaseUrl() {
    return globalThis.location?.origin || "https://www.hrjlhy.com/";
}

export function sanitizeProjectUrl(rawUrl = "", baseUrl = getPreviewBaseUrl()) {
    if (typeof rawUrl !== "string" || !rawUrl.trim() || rawUrl === "about:blank") {
        return "about:blank";
    }

    try {
        const url = new URL(rawUrl, baseUrl);
        return url.protocol === "http:" || url.protocol === "https:"
            ? url.href
            : "about:blank";
    } catch {
        return "about:blank";
    }
}

export function sanitizeProjectUrls(urls = [], baseUrl = getPreviewBaseUrl()) {
    if (!Array.isArray(urls)) return [];
    return [...new Set(
        urls.map((url) => sanitizeProjectUrl(url, baseUrl))
            .filter((url) => url !== "about:blank")
    )];
}

// The gallery shares a host across projects. Keep their declared page icons
// local so a cold start doesn't depend on the iframe or a third-party service.
const portfolioIcons = new Map([
    ["/index_old.html", "portfolio.ico"],
    ["/smzdm.html", "smzdm.ico"],
    ["/win10.html", "win10.ico"],
    ["/homework/190528/story.html", "story.ico"],
    ["/3D-map/", "3d-map.png"],
    ["/onesketch/", "onesketch.svg"],
    ["/7-26-interview/", "react.png"],
    ["/edu/", "react.png"],
    ["/surgical/", "react.png"],
    ["/WhoIsTheAI/", "who-is-the-ai.ico"],
]);

export function getProjectIconUrl(rawUrl) {
    const url = new URL(sanitizeProjectUrl(rawUrl));
    if (url.href === "about:blank") return "";
    const host = url.hostname.replace(/^www\./, "");
    if (host === "parseeker.com") return "/resources/project-icons/par-seeker.png";
    if (host === "rauschmayer.com") return "/resources/project-icons/rauschmayer.svg";
    if (host === "hrjlhy.com") {
        const path = url.pathname.replace(/\/index\.html$/, "/");
        const icon = portfolioIcons.get(path);
        return icon ? `/resources/project-icons/${icon}` : "/resources/favicon.png";
    }
    return new URL("/favicon.ico", url).href;
}

export function formatProjectSubtitle(tags) {
    if (!Array.isArray(tags)) return "";
    return tags.filter((tag) => typeof tag === "string").map((tag) => tag.trim()).filter(Boolean).join(" · ");
}

export function getMobilePreviewLayout(name, url) {
    if (!url || isMobileProjectName(name)) return "portrait";

    const { hostname, pathname } = new URL(url);
    const officeFile = /(?:\.|%2e)(?:pdf|docx?|pptx?|xlsx?|odt|odp|ods|rtf|txt|csv|epub)$/i.test(pathname);
    const driveFile = hostname === "drive.google.com" && /^\/(file\/d\/|open\/?$|uc\/?$)/.test(pathname);
    const googleDoc = hostname === "docs.google.com" && /^\/(document|presentation|spreadsheets|forms|viewer(?:ng)?|gview)(?:\/|$)/.test(pathname);
    return officeFile || driveFile || googleDoc ? "portrait" : "landscape";
}

function previewDocumentUrl(rawUrl, baseUrl) {
    const safeUrl = sanitizeProjectUrl(rawUrl, baseUrl);
    if (safeUrl === "about:blank") return null;

    const url = new URL(safeUrl);
    url.search = "";
    url.hash = "";
    return url.href;
}

// Resolve the actual project rather than assuming a list index remains stable
// after sorting, inserting, or deleting records.
export function findDefaultPortfolioProjectIndex(
    projects,
    defaultUrl = DEFAULT_PORTFOLIO_URL,
) {
    if (!Array.isArray(projects)) return -1;
    const target = previewDocumentUrl(defaultUrl, DEFAULT_PORTFOLIO_URL);
    if (!target) return -1;

    return projects.findIndex((project) =>
        Array.isArray(project?.URLs) && project.URLs.some((url) =>
            previewDocumentUrl(url, DEFAULT_PORTFOLIO_URL) === target
        )
    );
}

function normalizeProjectLookupName(value) {
    return String(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function projectSlug(value) {
    return String(value).trim().toLowerCase().replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function isParSeekerProjectName(name) {
    return parSeekerSlugs.has(projectSlug(name));
}

export function isMobileProjectName(name) {
    return /\(mobile\)\s*$/i.test(name) || isParSeekerProjectName(name);
}

export function findProjectIndexFromLink(projects, projectName) {
    const targetName = normalizeProjectLookupName(projectName);
    const targetSlug = projectSlug(projectName);
    const exact = projects.findIndex((project) => {
        const name = project?.name || "";
        return normalizeProjectLookupName(name) === targetName || projectSlug(name) === targetSlug;
    });
    return exact === -1 && parSeekerSlugs.has(targetSlug)
        ? projects.findIndex((project) => isParSeekerProjectName(project?.name))
        : exact;
}

// Each iframe owns at most one timeout. Clearing a preview removes its event
// handlers too, so an old mouseleave cannot restart a discarded rotator.
export function createIframeRotators({
    baseUrl = getPreviewBaseUrl(),
    setTimeout: scheduleTimeout = globalThis.setTimeout.bind(globalThis),
    clearTimeout: cancelTimeout = globalThis.clearTimeout.bind(globalThis),
    random = Math.random,
} = {}) {
    const records = new Map();
    let active = true;

    function pause(record) {
        if (record.timer !== null) {
            cancelTimeout(record.timer);
            record.timer = null;
        }
    }

    function canRun(record) {
        return !record.disposed && active && record.active &&
            !record.hovered && !record.focused;
    }

    function detach(iframe) {
        const record = records.get(iframe);
        if (!record) return;

        record.disposed = true;
        pause(record);
        for (const [name, listener] of Object.entries(record.listeners)) {
            iframe.removeEventListener(name, listener);
        }
        records.delete(iframe);
    }

    function schedule(record) {
        if (!canRun(record) || record.timer !== null) return;
        if (record.iframe.isConnected === false) {
            detach(record.iframe);
            return;
        }

        const jitter = record.firstTick
            ? Math.floor(Math.max(0, Math.min(1, Number(random()) || 0)) * record.jitter)
            : 0;

        record.timer = scheduleTimeout(() => {
            record.timer = null;
            if (!canRun(record)) return;
            if (record.iframe.isConnected === false) {
                detach(record.iframe);
                return;
            }

            record.firstTick = false;
            record.index = (record.index + 1) % record.urls.length;
            record.iframe.src = record.urls[record.index];
            record.iframe.dataset.urlIndex = String(record.index);
            schedule(record);
        }, record.delay + jitter);
    }

    function attach(iframe, urls, delay = 5000, jitter = 800) {
        if (!iframe) return false;
        detach(iframe);

        const safeUrls = sanitizeProjectUrls(urls, baseUrl);
        if (safeUrls.length <= 1) return false;

        const currentUrl = sanitizeProjectUrl(iframe.getAttribute("src"), baseUrl);
        const currentIndex = safeUrls.indexOf(currentUrl);
        const record = {
            iframe,
            urls: safeUrls,
            index: Math.max(0, currentIndex),
            delay: Number.isFinite(delay) && delay > 0 ? delay : 5000,
            jitter: Number.isFinite(jitter) && jitter >= 0 ? jitter : 0,
            firstTick: true,
            active: true,
            hovered: false,
            focused: false,
            disposed: false,
            timer: null,
            listeners: {},
        };

        record.listeners = {
            mouseenter: () => {
                record.hovered = true;
                pause(record);
            },
            mouseleave: () => {
                record.hovered = false;
                schedule(record);
            },
            focusin: () => {
                record.focused = true;
                pause(record);
            },
            focusout: () => {
                record.focused = false;
                schedule(record);
            },
        };

        iframe.dataset.urlIndex = String(record.index);
        records.set(iframe, record);
        for (const [name, listener] of Object.entries(record.listeners)) {
            iframe.addEventListener(name, listener);
        }
        schedule(record);
        return true;
    }

    function setActive(value, iframe) {
        if (iframe !== undefined) {
            const record = records.get(iframe);
            if (!record) return;
            record.active = Boolean(value);
            if (canRun(record)) schedule(record);
            else pause(record);
            return;
        }

        active = Boolean(value);
        for (const record of records.values()) {
            if (canRun(record)) schedule(record);
            else pause(record);
        }
    }

    return {
        attach,
        detach,
        setActive,
        clear() {
            for (const iframe of [...records.keys()]) detach(iframe);
        },
        get size() {
            return records.size;
        },
    };
}
