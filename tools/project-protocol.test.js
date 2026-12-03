import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { attachProjectSocket, sendProjectMessage } from "./project-protocol.js";
import { ProjectRequestError } from "./project-service.js";

class SocketFixture extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    send(message, callback) { this.sent.push(JSON.parse(message)); callback?.(); }
    request(message) { this.emit("message", Buffer.from(JSON.stringify(message)), false); }
    terminate() { this.readyState = 3; this.emit("close"); }
    close() { this.terminate(); }
}
const flush = () => new Promise(setImmediate);

test("success replies correlate positive request IDs and still support legacy clients", async () => {
    const socket = new SocketFixture();
    attachProjectSocket(socket, async (year) => [{ year }]);
    socket.request({ type: "projects", year: "02025", requestId: 7 });
    await flush();
    assert.deepEqual(socket.sent[0], { type: "projects", year: 2025, data: [{ year: 2025 }], requestId: 7 });
    socket.request({ type: "projects" });
    await flush();
    assert.equal(socket.sent[1].year, "all");
    assert.equal(Object.hasOwn(socket.sent[1], "requestId"), false);
});

test("normal validation errors identify their class and preserve valid request IDs", () => {
    const socket = new SocketFixture();
    attachProjectSocket(socket, async () => []);
    socket.request({ type: "projects", year: 2015, requestId: 8 });
    socket.request({ type: "other", requestId: 9 });
    socket.request({ type: "projects", requestId: "10" });
    assert.deepEqual(socket.sent.map((item) => [item.code, item.requestId, item.retryable]), [
        ["INVALID_YEAR", 8, false], ["UNSUPPORTED_TYPE", 9, false], ["INVALID_REQUEST_ID", undefined, false],
    ]);
});

test("only the latest waiting request remains while one request is active", async () => {
    const socket = new SocketFixture();
    let finishFirst;
    const first = new Promise((resolve) => { finishFirst = resolve; });
    const called = [];
    attachProjectSocket(socket, async (year) => {
        called.push(year);
        return year === 2025 ? first : [];
    });
    socket.request({ type: "projects", year: 2025, requestId: 1 });
    socket.request({ type: "projects", year: 2024, requestId: 2 });
    socket.request({ type: "projects", year: 2023, requestId: 3 });
    assert.deepEqual(called, [2025]);
    assert.equal(socket.sent[0].code, "REQUEST_SUPERSEDED");
    assert.equal(socket.sent[0].requestId, 2);
    finishFirst([]);
    await flush();
    assert.deepEqual(called, [2025, 2023]);
    assert.deepEqual(socket.sent.filter((item) => item.type === "projects").map((item) => item.requestId), [1, 3]);
});

test("rate and database errors are retryable, correlated, and do not leak database details", async () => {
    const socket = new SocketFixture();
    let clock = 0;
    attachProjectSocket(socket, async () => {
        throw new ProjectRequestError("DATABASE_UNAVAILABLE", "Project data is temporarily unavailable.", {
            retryable: true, retryAfterMs: 1000,
        });
    }, { burst: 1, requestsPerSecond: 1, now: () => clock });
    socket.request({ type: "projects", year: 2025, requestId: 1 });
    await flush();
    socket.request({ type: "projects", year: 2024, requestId: 2 });
    assert.equal(socket.sent[0].code, "DATABASE_UNAVAILABLE");
    assert.equal(socket.sent[0].requestId, 1);
    assert.equal(socket.sent[1].code, "RATE_LIMITED");
    assert.equal(socket.sent[1].requestId, 2);
    assert.equal(socket.sent[1].retryAfterMs, 1000);
    clock = 1000;
    socket.request({ type: "projects", year: 2024, requestId: 3 });
    await flush();
    assert.equal(socket.sent[2].code, "DATABASE_UNAVAILABLE");
});

test("transport errors stay local and closed or slow sockets do not accumulate sends", () => {
    const socket = new SocketFixture();
    let observed = false;
    attachProjectSocket(socket, async () => [], { onSocketError: () => { observed = true; } });
    assert.doesNotThrow(() => socket.emit("error", new Error("fixture transport error")));
    assert.equal(observed, true);
    assert.equal(socket.readyState, 3);
    assert.equal(sendProjectMessage(socket, { type: "projects" }), false);
    const slow = new SocketFixture();
    slow.bufferedAmount = 3 * 1024 * 1024;
    assert.equal(sendProjectMessage(slow, { type: "projects" }), false);
    assert.equal(slow.sent.length, 0);
    assert.equal(slow.readyState, 3);
});
