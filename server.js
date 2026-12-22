import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";
import { MongoClient } from "mongodb";
import "dotenv/config";
import { createAnalyticsBotExclusions } from "./tools/analytics-bot-exclusions.js";
import { getAnalyticsClientIp } from "./tools/analytics-client-ip.js";
import { loadAnalyticsGeoIp } from "./tools/analytics-geoip.js";
import { createAnalyticsOwnerIps } from "./tools/analytics-owner-ips.js";
import { createAnalyticsRouter } from "./tools/analytics-router.js";
import { createAnalyticsStore } from "./tools/analytics-store.js";
import { createAnalyticsVisitorStore } from "./tools/analytics-visitor-store.js";
import { createContactStore } from "./tools/contact-store.js";
import { createProjectListService, createProjectLoader, createProjectService } from "./tools/project-service.js";
import { attachProjectSocket, MAX_REQUEST_BYTES } from "./tools/project-protocol.js";
import { getBackendPort } from "./tools/server-settings.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = getBackendPort();
const MONGODB_URI = process.env.MONGODB_URI;
const serveSource = process.argv.includes("--source");
const localOrigin = `http://127.0.0.1:${PORT}`;
const trustNginx = !serveSource && process.env.ANALYTICS_TRUST_NGINX === "true";
const clientIp = (req) => getAnalyticsClientIp(req, trustNginx);
const hmrPath = "/vite-hmr";

if (!MONGODB_URI) {
    console.error("Missing MONGODB_URI in .env");
    process.exit(1);
}

const app = express();
app.disable("x-powered-by");

const httpServer = http.createServer(app);
const wss = new WebSocketServer({
    noServer: true,
    // Requests contain only a message type, a year, and an optional request ID.
    maxPayload: MAX_REQUEST_BYTES,
    perMessageDeflate: false,
});
const socketAddresses = new WeakMap();
httpServer.on("upgrade", async (req, socket, head) => {
    const pathname = req.url?.split("?", 1)[0];
    if (pathname !== "/ws") {
        if (!serveSource || pathname !== hmrPath || req.headers["sec-websocket-protocol"] !== "vite-hmr") socket.destroy();
        return;
    }

    try {
        const ip = clientIp(req);
        if (await visitorStore.isBlocked(ip)) {
            socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
            return;
        }
        if (socket.destroyed || shuttingDown) return socket.destroy();
        wss.handleUpgrade(req, socket, head, (connection) => {
            socketAddresses.set(connection, ip);
            wss.emit("connection", connection, req);
        });
    } catch {
        socket.destroy();
    }
});

let client;
let vite;
let visitorStore;
let shutdownPromise;
let shuttingDown = false;
function shutdown(exitCode = 0) {
    process.exitCode = Math.max(Number(process.exitCode) || 0, exitCode);
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;

    shutdownPromise = (async () => {
        const deadline = setTimeout(() => {
            for (const socket of wss.clients) socket.terminate();
            httpServer.closeAllConnections?.();
        }, 5000);
        deadline.unref();

        for (const socket of wss.clients) socket.close(1001, "Server restarting");
        await Promise.allSettled([
            new Promise((resolve) => wss.close(resolve)),
            new Promise((resolve) => httpServer.close(resolve)),
            vite?.close(),
            client?.close(),
        ]);
        clearTimeout(deadline);
    })();
    return shutdownPromise;
}

// These errors are not raised inside the per-message try/catch.
wss.on("error", () => {
    console.error("WebSocket server encountered a transport error.");
});
httpServer.on("error", () => {
    console.error("HTTP server could not continue listening.");
    void shutdown(1);
});
process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

async function mountFrontend() {
    app.use("/ws", (_req, res) => res.sendStatus(404));
    if (serveSource) {
        // Keep browser navigation outside the app scope used by other localhost projects.
        app.get(["/", "/index.html", "/analytics.html"], (req, res, next) => {
            if (req.hostname === "localhost" && req.get("Sec-Fetch-Dest") === "document") {
                return res.set("Cache-Control", "no-store").redirect(localOrigin + req.originalUrl);
            }
            next();
        });
        const { createServer } = await import("vite");
        // The API and project socket already run on this server. Do not load the
        // standalone Vite proxy, which would send /ws back to this same port.
        vite = await createServer({
            configFile: false,
            root: __dirname,
            resolve: { preserveSymlinks: true },
            server: { middlewareMode: true, hmr: { server: httpServer, path: hmrPath } },
        });
        app.use(vite.middlewares);
        return;
    }

    const staticDir = path.join(__dirname, "dist");
    app.use(express.static(staticDir, {
        dotfiles: "ignore",
        index: false,
        maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
    }));
    app.get(/^\/(?!ws).*/, (req, res, next) => {
        if (path.extname(req.path)) return next();
        res.sendFile(path.join(staticDir, "index.html"));
    });
}

async function main() {
    client = new MongoClient(MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        socketTimeoutMS: 10000,
    });
    await client.connect();
    if (shuttingDown) return;
    const db = client.db(process.env.MONGODB_DB || "careerTimeline");
    const projectCollection = process.env.MONGODB_COLLECTION || "projects";
    const getProjectList = createProjectListService(db, { collectionName: projectCollection });
    const loadProjects = createProjectLoader(db, {
        getProjectList,
        dashboardCollectionName: process.env.MONGODB_DASHBOARD_COLLECTION || "dashboards",
        architectureCollectionName: process.env.MONGODB_ARCHITECTURE_COLLECTION || "projectArchitectures",
    });
    const getProjects = createProjectService(loadProjects);
    wss.on("connection", (socket) => attachProjectSocket(socket, getProjects, {
        onSocketError: () => console.warn("A WebSocket connection closed after a transport error."),
    }));
    const analytics = createAnalyticsStore(db, projectCollection);
    const contacts = createContactStore(db);
    const ownerIps = createAnalyticsOwnerIps(db);
    const crawlerExclusions = createAnalyticsBotExclusions(db);
    const locate = await loadAnalyticsGeoIp(process.env.ANALYTICS_GEOIP_DB || undefined).catch((error) => {
        if (error.code !== "ENOENT" || process.env.ANALYTICS_GEOIP_DB) {
            console.warn("Could not open the IP geolocation database.");
        }
        return null;
    });
    visitorStore = createAnalyticsVisitorStore(db, {
        locate,
        onBlockReadError: () => console.warn("Could not refresh the visitor IP block list."),
    });
    app.use(async (req, res, next) => {
        if (await visitorStore.isBlocked(clientIp(req))) {
            return res.set("Cache-Control", "no-store").sendStatus(403);
        }
        next();
    });
    app.get("/ws/project-list", async (_req, res) => {
        try {
            const projects = await getProjectList(null);
            res.set("Cache-Control", "private, max-age=30").json(projects);
        } catch {
            // The socket still handles retries and reports any persistent error.
            res.set("Cache-Control", "no-store").sendStatus(503);
        }
    });
    app.use("/ws/analytics", createAnalyticsRouter({
        store: analytics,
        contacts,
        visitors: visitorStore,
        ownerIps,
        crawlerExclusions,
        clientIp,
        password: process.env.ANALYTICS_ADMIN_PASSWORD,
        onIpBlocked: (ip) => {
            for (const socket of wss.clients) {
                if (socketAddresses.get(socket) === ip) socket.close(1008, "Access denied");
            }
        },
    }));
    void analytics.ensureIndexes().catch(() => console.warn("Analytics index could not be initialized."));
    void contacts.ensureIndexes().catch(() => console.warn("Contact index could not be initialized."));
    void ownerIps.ensureDocument().catch(() => console.warn("Analytics owner IP settings could not be initialized."));
    void crawlerExclusions.ensureDocument().catch(() => console.warn("Analytics crawler exclusions could not be initialized."));
    void visitorStore.ensureIndexes().catch(() => console.warn("Visitor analytics index could not be initialized."));

    await mountFrontend();
    if (shuttingDown) {
        await vite?.close();
        return;
    }
    await new Promise((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(PORT, serveSource || trustNginx ? "127.0.0.1" : undefined, () => {
            httpServer.off("error", reject);
            resolve();
        });
    });
    const origin = serveSource ? localOrigin : `http://localhost:${PORT}`;
    console.log(`Server running on ${origin} (${serveSource ? "Vite source" : "production build"})`);
}

main().catch(async () => {
    // Driver errors can contain connection details; do not expose credentials.
    console.error("Server startup failed. Check MongoDB connectivity and PORT configuration.");
    await shutdown(1);
});
