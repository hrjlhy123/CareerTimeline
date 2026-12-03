import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";
import { MongoClient } from "mongodb";
import "dotenv/config";
import { createProjectLoader, createProjectService } from "./tools/project-service.js";
import { attachProjectSocket, MAX_REQUEST_BYTES } from "./tools/project-protocol.js";
import { getBackendPort } from "./tools/server-settings.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = getBackendPort();
const MONGODB_URI = process.env.MONGODB_URI;

if (!MONGODB_URI) {
    console.error("Missing MONGODB_URI in .env");
    process.exit(1);
}

const app = express();
app.disable("x-powered-by");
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

const httpServer = http.createServer(app);
const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    // Requests contain only a message type, a year, and an optional request ID.
    maxPayload: MAX_REQUEST_BYTES,
    perMessageDeflate: false,
});

let client;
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

async function main() {
    client = new MongoClient(MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
        socketTimeoutMS: 10000,
    });
    await client.connect();
    if (shuttingDown) return;
    const loadProjects = createProjectLoader(client.db(process.env.MONGODB_DB || "careerTimeline"), {
        collectionName: process.env.MONGODB_COLLECTION || "projects",
        dashboardCollectionName: process.env.MONGODB_DASHBOARD_COLLECTION || "dashboards",
        architectureCollectionName: process.env.MONGODB_ARCHITECTURE_COLLECTION || "projectArchitectures",
    });
    const getProjects = createProjectService(loadProjects);
    wss.on("connection", (socket) => attachProjectSocket(socket, getProjects, {
        onSocketError: () => console.warn("A WebSocket connection closed after a transport error."),
    }));

    await new Promise((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(PORT, () => {
            httpServer.off("error", reject);
            resolve();
        });
    });
    console.log(`Server running on http://localhost:${PORT}`);
}

main().catch(async () => {
    // Driver errors can contain connection details; do not expose credentials.
    console.error("Server startup failed. Check MongoDB connectivity and PORT configuration.");
    await shutdown(1);
});
