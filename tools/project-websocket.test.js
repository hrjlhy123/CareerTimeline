import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import { attachProjectSocket, MAX_REQUEST_BYTES } from "./project-protocol.js";
import { createProjectService } from "./project-service.js";

test("normal WebSocket requests round-trip correlated data and classified business errors", { timeout: 5000 }, async (context) => {
    const transportErrors = [];
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/ws", maxPayload: MAX_REQUEST_BYTES });
    wss.on("error", (error) => transportErrors.push(error));
    const getProjects = createProjectService(async (year) => year === 2025 ? [{ year, name: "Example" }] : []);
    wss.on("connection", (socket) => attachProjectSocket(socket, getProjects));
    await once(wss, "listening");
    const socket = new WebSocket(`ws://127.0.0.1:${wss.address().port}/ws`);
    socket.on("error", (error) => transportErrors.push(error));
    context.after(async () => {
        socket.terminate();
        for (const client of wss.clients) client.terminate();
        await new Promise((resolve) => wss.close(resolve));
    });
    await once(socket, "open");

    async function request(message) {
        const response = once(socket, "message");
        socket.send(JSON.stringify(message));
        const [raw] = await response;
        return JSON.parse(raw.toString());
    }
    assert.deepEqual(await request({ type: "projects", year: 2025, requestId: 101 }), {
        type: "projects", year: 2025, requestId: 101, data: [{ year: 2025, name: "Example" }],
    });
    assert.deepEqual(await request({ type: "projects", year: 2016 }), {
        type: "projects", year: 2016, data: [],
    });
    const invalidYear = await request({ type: "projects", year: 2015, requestId: 102 });
    assert.equal(invalidYear.type, "error");
    assert.equal(invalidYear.code, "INVALID_YEAR");
    assert.equal(invalidYear.requestId, 102);
    assert.equal(invalidYear.retryable, false);
    assert.deepEqual(transportErrors, []);
});
