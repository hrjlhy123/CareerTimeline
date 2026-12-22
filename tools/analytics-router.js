import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import express from "express";
import { getAnalyticsClientIp, isLoopbackAddress, normalizePublicIp } from "./analytics-client-ip.js";
import { isAnalyticsPeriod, normalizeAnalyticsTimeZone } from "./analytics-store.js";
import { isValidContact } from "./contact-validation.js";
import { normalizeProjectSource } from "./project-source.js";
import { isTimelineYear } from "./timeline-years.js";
import {
    MAX_VISIT_SECONDS,
    MAX_VISIT_SEGMENTS,
    parseVisitorFilters,
    parseVisitorHistoryDeletion,
    parseVisitorHistoryFilters,
    parseVisitorMapFilters,
} from "./analytics-visitor-store.js";

const scryptAsync = promisify(scrypt);
const COOKIE = "career_analytics_session";
const ANALYTICS_PATH = "/ws/analytics";
const ADMIN_PATH = "/ws/analytics/admin";
const SESSION_DURATION = 4 * 60 * 60 * 1000;
const RATE_WINDOW = 15 * 60 * 1000;
const MAX_PASSWORD_BYTES = 256;
const KEY_SIZE = 32;
const VISIT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function rateLimiter({ limit, duration, maxKeys, now }) {
    const entries = new Map();
    let nextSweep = 0;

    return (key) => {
        const time = now();
        if (time >= nextSweep) {
            for (const [id, entry] of entries) {
                if (entry.resetAt <= time) entries.delete(id);
            }
            nextSweep = time + Math.min(duration, 60_000);
        }
        let entry = entries.get(key);
        if (!entry || entry.resetAt <= time) {
            if (!entry && entries.size >= maxKeys) return Math.ceil((nextSweep - time) / 1000);
            entry = { count: 0, resetAt: time + duration };
            entries.set(key, entry);
        }
        if (entry.count >= limit) return Math.ceil((entry.resetAt - time) / 1000);
        entry.count++;
        return 0;
    };
}

function isLoopbackHost(hostname) {
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function originContext(req) {
    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin") return null;
    const origin = req.get("origin");
    if (!origin) return null;

    try {
        const source = new URL(origin);
        const host = req.get("host");
        if (!host) return null;
        const target = new URL("http://" + host);
        if (target.username || target.password || target.pathname !== "/" || target.search || target.hash) return null;
        const isLocal = isLoopbackAddress(req.socket.remoteAddress);
        const localDevelopment = isLocal && isLoopbackHost(source.hostname) &&
            isLoopbackHost(target.hostname) && source.protocol === "http:";

        // Vite's loopback proxy may change the upstream Host port.
        if (source.origin !== origin || (!localDevelopment && source.host !== target.host)) return null;
        if (localDevelopment) return { secure: false };
        // The production HTTPS reverse proxy connects over loopback.
        if (source.protocol === "https:" && (isLocal || req.socket.encrypted)) return { secure: true };
    } catch {
        return null;
    }
    return null;
}

function requestToken(req) {
    const cookie = req.get("cookie")?.split(";").find((part) => part.trimStart().startsWith(COOKIE + "="));
    const token = cookie?.trim().slice(COOKIE.length + 1);
    return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function rejectLimited(res, retry) {
    if (!retry) return false;
    res.set("Retry-After", String(retry)).status(429).json({ error: "Too many requests. Try again later." });
    return true;
}

function validPassword(password) {
    return typeof password === "string" && password.length > 0 && Buffer.byteLength(password) <= MAX_PASSWORD_BYTES;
}

function parseVisitArrival(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const hostname = typeof value.sourceDomain === "string"
        ? value.sourceDomain.trim().toLowerCase().replace(/\.$/, "") : "";
    const labels = hostname.split(".");
    const sourceDomain = hostname.length <= 253 && labels.every((label) =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? hostname : null;
    const project = typeof value.project === "string" ? value.project.trim() : "";
    const year = isTimelineYear(value.year) ? Number(value.year) : null;
    const projectLink = project && Buffer.byteLength(project) <= 512 ? { project, year } : null;
    return { sourceDomain, projectLink };
}

function validSeconds(value) {
    return Number.isInteger(value) && value >= 0 && value <= MAX_VISIT_SECONDS;
}

function validProject({ year, name }) {
    return Number.isInteger(year) && year >= 1 && year <= 9999 &&
        typeof name === "string" && name.trim() && Buffer.byteLength(name) <= 512;
}

function analyticsEvent(body) {
    const { visitId } = body ?? {};
    const hasVisitId = typeof visitId === "string" && visitId.length === 36 && VISIT_ID.test(visitId);
    if (body?.type === "visit") {
        if (visitId !== undefined && !hasVisitId) return null;
        return { type: "visit", visitId: visitId?.toLowerCase(), arrival: parseVisitArrival(body.arrival) };
    }
    if (body?.type === "duration" && hasVisitId && validSeconds(body.visibleSeconds)) {
        return { type: "duration", visitId: visitId.toLowerCase(), visibleSeconds: body.visibleSeconds };
    }
    if (body?.type === "page-duration" && hasVisitId) {
        const { segment, startedSeconds, visibleSeconds, name, year } = body;
        const validPage = name === undefined
            ? year === undefined || (Number.isInteger(year) && isTimelineYear(year)) : validProject(body);
        if (!Number.isInteger(segment) || segment < 0 || segment >= MAX_VISIT_SEGMENTS ||
            !validSeconds(startedSeconds) || !validSeconds(visibleSeconds) || !validPage) return null;
        return {
            type: "page-duration", visitId: visitId.toLowerCase(), segment, startedSeconds, visibleSeconds,
            ...(year === undefined ? {} : { year }),
            ...(name === undefined ? {} : { name }),
        };
    }
    if (body?.type === "project" && validProject(body)) {
        return { type: "project", year: body.year, name: body.name, source: normalizeProjectSource(body.source) };
    }
    return null;
}

function getVisitorDevice(req) {
    const agent = req.get("user-agent") ?? "";
    if (/(?:bot\b|crawler|spider|headless)/i.test(agent)) return "unknown";
    if (/iPad|Tablet|Kindle|Silk\/|PlayBook|Macintosh.*Mobile\//i.test(agent) ||
        (/Android/i.test(agent) && !/Mobile/i.test(agent))) return "tablet";
    if (req.get("sec-ch-ua-mobile") === "?1" ||
        /iPhone|iPod|Android|Windows Phone|\bMobile\b/i.test(agent)) return "mobile";
    return /Windows NT|Macintosh|Mac OS X|X11|CrOS|Linux/i.test(agent) ? "desktop" : "unknown";
}

export function createAnalyticsRouter({
    store, visitors, ownerIps, crawlerExclusions, contacts, password,
    clientIp = getAnalyticsClientIp, onIpBlocked = () => {}, now = Date.now,
}) {
    const router = express.Router();
    const json = express.json({ limit: "1kb", inflate: false });
    const salt = randomBytes(16);
    const verifier = validPassword(password) ? scryptSync(password, salt, KEY_SIZE) : null;
    const sessions = new Map();
    const loginAddress = rateLimiter({ limit: 5, duration: RATE_WINDOW, maxKeys: 512, now });
    const loginGlobal = rateLimiter({ limit: 20, duration: RATE_WINDOW, maxKeys: 1, now });
    const telemetryAddress = rateLimiter({ limit: 180, duration: 60_000, maxKeys: 512, now });
    const telemetryGlobal = rateLimiter({ limit: 800, duration: 60_000, maxKeys: 1, now });
    const contactAddress = rateLimiter({ limit: 5, duration: RATE_WINDOW, maxKeys: 512, now });
    const contactGlobal = rateLimiter({ limit: 60, duration: 60_000, maxKeys: 1, now });
    let verifying = 0;
    let recording = 0;

    router.use((_req, res, next) => {
        res.set({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Robots-Tag": "noindex, nofollow",
        });
        next();
    });

    function sameOriginJson(req, res, next) {
        const context = originContext(req);
        if (!context) return res.status(403).json({ error: "Use the analytics endpoint from this site." });
        if (!req.is("application/json")) return res.status(415).json({ error: "Expected application/json." });
        res.locals.analyticsContext = context;
        next();
    }

    function authenticated(req) {
        const token = requestToken(req);
        const expiry = token ? sessions.get(token) : undefined;
        if (!expiry) return false;
        if (expiry > now()) return true;
        sessions.delete(token);
        return false;
    }

    function cookieOptions(res) {
        return { httpOnly: true, sameSite: "strict", path: ANALYTICS_PATH, ...res.locals.analyticsContext };
    }

    function requireAdmin(req, res, next) {
        if (authenticated(req)) return next();
        res.status(401).json({ error: "Admin sign-in required." });
    }

    // Report totals follow the saved rules. Visitor tools also hide the
    // current admin address, even when it hasn't been added to ownerIps.
    async function analyticsExclusions(currentIp = null) {
        if (!ownerIps && !crawlerExclusions) return {};
        const [configured, crawlerSettings] = await Promise.all([ownerIps?.list(), crawlerExclusions?.get()]);
        const excluded = [...new Set([
            ...(configured ?? []), ...(ownerIps && currentIp ? [currentIp] : []), ...(crawlerSettings?.excludedIps ?? []),
        ])];
        return { configured, excluded, crawlerSettings };
    }

    router.get("/access", (_req, res) => res.sendStatus(204));

    // Explicit contact requests are independent of telemetry and its exclusions.
    router.post("/contacts", sameOriginJson, json, async (req, res) => {
        if (!contacts) return res.sendStatus(503);
        const contact = req.body?.contact;
        if (!isValidContact(contact)) return res.status(400).json({ error: "Enter a valid email or phone number." });
        const ip = clientIp(req);
        const address = ip || req.socket.remoteAddress || "unknown";
        if (rejectLimited(res, contactAddress(address) || contactGlobal("*"))) return;
        await contacts.submit(ip, contact.trim());
        res.sendStatus(204);
    });

    router.post("/events", sameOriginJson, (req, res, next) => {
        const address = clientIp(req) || req.socket.remoteAddress || "unknown";
        if (!rejectLimited(res, recording >= 16 ? 1 : telemetryAddress(address) || telemetryGlobal("*"))) next();
    }, json, async (req, res) => {
        const event = analyticsEvent(req.body);
        if (!event) return res.status(400).json({ error: "Invalid analytics event." });
        if (rejectLimited(res, recording >= 16 ? 1 : 0)) return;
        recording++;
        try {
            const ip = clientIp(req);
            if (authenticated(req) || (ip && ownerIps && (await ownerIps.list()).includes(ip))) {
                return res.sendStatus(204);
            }
            if (event.type === "duration") {
                if (ip && visitors) await visitors.recordDuration(ip, event.visitId, event.visibleSeconds);
            } else if (event.type === "page-duration") {
                if (ip && visitors) await visitors.recordPageDuration(ip, event);
            } else if (event.type === "visit") {
                if (!ip) return res.sendStatus(204);
                let seenAt = now();
                if (visitors) {
                    const arrival = event.arrival && { sourceDomain: event.arrival.sourceDomain };
                    if (arrival) {
                        try {
                            arrival.entryProject = event.arrival.projectLink
                                ? await store.resolveEntryProject(event.arrival.projectLink) : null;
                        } catch {
                            console.warn("Could not resolve an analytics entry project.");
                        }
                    }
                    const crawlerSettings = await crawlerExclusions?.get().catch(() => {
                        console.warn("Could not classify an analytics visit.");
                    });
                    seenAt = await visitors.recordVisit(ip, {
                        visitId: event.visitId,
                        device: getVisitorDevice(req),
                        seenAt,
                        arrival,
                        countingMode: "ip-interval",
                        trafficClass: crawlerSettings?.classify(ip),
                    });
                }
                if (seenAt !== null) await store.record({ type: "visit" }, ip, seenAt);
            } else if (!(await store.record(event, ip))) {
                return res.status(404).json({ error: "Project not found." });
            }
            res.sendStatus(204);
        } finally {
            recording--;
        }
    });

    router.get("/admin/session", (req, res) => {
        res.json({ authenticated: authenticated(req), configured: Boolean(verifier) });
    });

    router.post("/admin/login", sameOriginJson, (req, res, next) => {
        if (!verifier) {
            return res.status(503).json({
                error: "Analytics login is not configured.",
                code: "ANALYTICS_PASSWORD_UNSET",
            });
        }

        const address = clientIp(req) || req.socket.remoteAddress || "unknown";
        if (!rejectLimited(res, verifying >= 2 ? 1 : loginAddress(address) || loginGlobal("*"))) next();
    }, json, async (req, res) => {
        if (!validPassword(req.body?.password)) return res.status(400).json({ error: "Enter an admin password." });
        if (rejectLimited(res, verifying >= 2 ? 1 : 0)) return;

        verifying++;
        let candidate;
        try {
            candidate = await scryptAsync(req.body.password, salt, KEY_SIZE);
        } finally {
            verifying--;
        }
        if (!timingSafeEqual(candidate, verifier)) {
            return res.status(401).json({ error: "Incorrect admin password." });
        }

        const previousToken = requestToken(req);
        if (previousToken) sessions.delete(previousToken);
        const time = now();
        for (const [token, expiry] of sessions) {
            if (expiry <= time) sessions.delete(token);
        }
        if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
        const token = randomBytes(32).toString("hex");
        sessions.set(token, time + SESSION_DURATION);
        res.cookie(COOKIE, token, { ...cookieOptions(res), maxAge: SESSION_DURATION });
        res.clearCookie(COOKIE, { ...cookieOptions(res), path: ADMIN_PATH });
        res.json({ authenticated: true });
    });

    router.post("/admin/logout", sameOriginJson, json, (req, res) => {
        const token = requestToken(req);
        if (token) sessions.delete(token);
        res.clearCookie(COOKIE, cookieOptions(res));
        res.clearCookie(COOKIE, { ...cookieOptions(res), path: ADMIN_PATH });
        res.sendStatus(204);
    });

    router.get("/admin/stats", requireAdmin, async (req, res) => {
        const { period = "day", timeZone = "UTC", summary } = req.query;
        if (!isAnalyticsPeriod(period)) return res.status(400).json({ error: "Invalid analytics period." });
        const zone = normalizeAnalyticsTimeZone(timeZone);
        if (!zone) return res.status(400).json({ error: "Invalid analytics time zone." });
        if (summary !== undefined && summary !== "all" &&
            (typeof summary !== "string" || !/^(0|[1-9]\d?)$/.test(summary))) {
            return res.status(400).json({ error: "Invalid analytics summary." });
        }
        const { excluded: excludedIps } = await analyticsExclusions();
        const allTimeSelected = summary === "all";
        const summaryOffset = allTimeSelected || summary === undefined ? undefined : Number(summary);
        const [report, allTime] = await Promise.all([
            store.stats(period, zone, excludedIps, { allTime: allTimeSelected, summaryOffset }),
            allTimeSelected ? store.allTimeStats(excludedIps) : undefined,
        ]);
        if (summary !== undefined && report.series.length && report.nextBucket) {
            const index = report.series.length - 1 - (summaryOffset < report.series.length ? summaryOffset : 0);
            report.chart = await store.chartStats(period, zone, excludedIps ?? [], {
                start: allTimeSelected ? null : report.series[index].bucket,
                end: allTimeSelected ? report.nextBucket : report.series[index + 1]?.bucket ?? report.nextBucket,
                asOf: report.asOf,
            });
        }
        if (!allTime) return res.json(report);
        const { projects, ...totals } = allTime;
        res.json({ ...report, projects, allTime: totals });
    });

    router.get("/admin/contacts", requireAdmin, async (req, res) => {
        if (!contacts) return res.sendStatus(404);
        const { page = "1" } = req.query;
        if (typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page)) {
            return res.status(400).json({ error: "Invalid contact page." });
        }
        res.json(await contacts.list(Number(page)));
    });

    router.post("/admin/contacts/delete", requireAdmin, sameOriginJson, json, async (req, res) => {
        if (!contacts) return res.sendStatus(404);
        const id = req.body?.id;
        if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id)) {
            return res.status(400).json({ error: "Invalid contact ID." });
        }
        if (!await contacts.delete(id)) return res.sendStatus(404);
        res.sendStatus(204);
    });

    router.get("/admin/visitors", requireAdmin, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const filters = parseVisitorFilters(req.query);
        if (!filters) return res.status(400).json({ error: "Invalid visitor filters." });
        const currentIp = clientIp(req);
        const { configured, excluded, crawlerSettings } = await analyticsExclusions(currentIp);
        const report = await visitors.list(filters, currentIp, excluded);
        if (crawlerSettings && report.rows) {
            report.rows = report.rows.map((row) => {
                const trafficClass = crawlerSettings.classify(row.ip);
                return trafficClass ? { ...row, trafficClass } : row;
            });
        }
        res.json({ ...report, currentIp, ownerIps: configured });
    });

    router.get("/admin/visitors/history", requireAdmin, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const filters = parseVisitorHistoryFilters(req.query);
        if (!filters) return res.status(400).json({ error: "Enter a valid public IP and visit history filters." });
        if ((await analyticsExclusions(clientIp(req))).excluded?.includes(filters.ip)) return res.sendStatus(404);
        res.json(await visitors.history(filters));
    });

    router.get("/admin/visitors/map-ips", requireAdmin, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const filters = parseVisitorMapFilters(req.query);
        if (!filters) return res.status(400).json({ error: "Invalid visitor map filters." });
        const currentIp = clientIp(req);
        const { excluded } = await analyticsExclusions(currentIp);
        res.json(await visitors.mapIps(filters, currentIp, excluded));
    });

    router.get("/admin/visitors/history/overview", requireAdmin, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const filters = parseVisitorHistoryFilters(req.query);
        if (!filters) return res.status(400).json({ error: "Enter a valid public IP and visit history filters." });
        if ((await analyticsExclusions(clientIp(req))).excluded?.includes(filters.ip)) return res.sendStatus(404);
        res.json(await visitors.historyOverview(filters));
    });

    router.post("/admin/owner-ips", requireAdmin, sameOriginJson, json, async (req, res) => {
        if (!ownerIps) return res.sendStatus(404);
        const { ip: value, current, excluded } = req.body ?? {};
        const ip = normalizePublicIp(current === true && value === undefined ? clientIp(req) : value);
        if (!ip || typeof excluded !== "boolean" || (current !== undefined && (current !== true || value !== undefined))) {
            return res.status(400).json({ error: "Enter a valid public IP address." });
        }
        await ownerIps.setExcluded(ip, excluded);
        res.json({ ip });
    });

    router.get("/admin/crawler-exclusions", requireAdmin, async (_req, res) => {
        if (!crawlerExclusions) return res.sendStatus(404);
        const { entries } = await crawlerExclusions.get();
        res.json({ entries });
    });

    router.post("/admin/crawler-exclusions", requireAdmin, sameOriginJson, json, async (req, res) => {
        if (!crawlerExclusions) return res.sendStatus(404);
        const { target, excluded } = req.body ?? {};
        const savedTarget = typeof excluded === "boolean" ? await crawlerExclusions.setExcluded(target, excluded) : null;
        if (!savedTarget) return res.status(400).json({ error: "Enter a public IP address or select an existing crawler range." });
        res.json({ target: savedTarget });
    });

    router.post("/admin/visitors/block", requireAdmin, sameOriginJson, json, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const ip = normalizePublicIp(req.body?.ip);
        const blocked = req.body?.blocked;
        if (!ip || typeof blocked !== "boolean") {
            return res.status(400).json({ error: "Enter a valid public IP and block status." });
        }
        const currentIp = clientIp(req);
        if (blocked && (!currentIp || ip === currentIp)) {
            return res.status(409).json({ error: "You can block another IP when your current public IP is available." });
        }
        await visitors.setBlocked(ip, blocked);
        if (blocked) onIpBlocked(ip);
        res.sendStatus(204);
    });

    router.post("/admin/visitors/history/delete", requireAdmin, sameOriginJson, json, async (req, res) => {
        if (!visitors) return res.sendStatus(404);
        const selection = parseVisitorHistoryDeletion(req.body);
        if (!selection) return res.status(400).json({ error: "Choose an IP or a supported history age." });
        res.json({ deletedCount: await visitors.deleteHistory(selection) });
    });

    router.use((error, _req, res, next) => {
        if (res.headersSent) return next(error);
        if (error.type === "entity.too.large") return res.status(413).json({ error: "Analytics request too large." });
        if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON." });
        if (error.status === 415) return res.status(415).json({ error: "Unsupported analytics request encoding." });
        res.status(503).json({ error: "Analytics temporarily unavailable." });
    });
    return router;
}
