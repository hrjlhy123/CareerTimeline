import test from "node:test";
import assert from "node:assert/strict";
import { createProjectConnection } from "./project-connection.js";

function createHarness(afterRender) {
    const sockets = [];
    const timers = new Map();
    const rendered = [];
    const statuses = [];
    let timerId = 0;

    class Socket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSED = 3;

        readyState = Socket.CONNECTING;
        sent = [];

        constructor() {
            sockets.push(this);
        }

        open() {
            this.readyState = Socket.OPEN;
            this.onopen();
        }

        close() {
            this.readyState = Socket.CLOSED;
            this.onclose();
        }

        send(message) {
            this.sent.push(JSON.parse(message));
        }

        respond(message) {
            this.onmessage({ data: JSON.stringify(message) });
        }
    }

    const connection = createProjectConnection({
        url: "ws://localhost/ws",
        Socket,
        schedule(callback, delay) {
            timers.set(++timerId, { callback, delay });
            return timerId;
        },
        cancel: (id) => timers.delete(id),
        onProjects(year, projects) {
            rendered.push({ year, projects });
            afterRender?.(year);
        },
        onStatus: (status, detail) => statuses.push({ status, detail }),
    });

    function runTimer(delay) {
        const match = [...timers].find(([, entry]) => entry.delay === delay);
        assert(match, `Expected an active ${delay}ms timer`);
        const [timer, task] = match;
        timers.delete(timer);
        task.callback();
    }

    return { connection, sockets, rendered, statuses, timers, runTimer };
}

test("only the final rendered list reports ready when a shared link requests a year", () => {
    const { connection, sockets, statuses } = createHarness((year) => {
        assert.equal(statuses.at(-1).status, "loading");
        if (year === "all") connection.request(2026);
    });
    connection.request();
    const socket = sockets[0];
    socket.open();
    socket.respond({ type: "projects", year: "all", requestId: 1, data: [] });
    assert.equal(statuses.at(-1).status, "loading");
    socket.respond({ type: "projects", year: 2026, requestId: 2, data: [] });
    assert.deepEqual(statuses.map(({ status }) => status), ["connecting", "loading", "loading", "ready"]);
});

test("reconnect delivers the most recent year even after projects were loaded", () => {
    const { connection, sockets, rendered, runTimer } = createHarness();
    connection.request();
    const first = sockets[0];
    first.open();
    first.respond({ type: "projects", year: "all", requestId: 1, data: [] });
    first.close();
    runTimer(1000);
    connection.request(2016);
    connection.request(2026);
    const replacement = sockets[1];
    replacement.open();
    assert.deepEqual(replacement.sent, [{ type: "projects", requestId: 3, year: 2026 }]);
    replacement.respond({ type: "projects", year: 2026, requestId: 3, data: [] });
    assert.deepEqual(rendered.map(({ year }) => year), ["all", 2026]);
});

test("a stale response cannot replace a later request for the same year", () => {
    const { connection, sockets, rendered } = createHarness();
    connection.request(2016);
    const socket = sockets[0];
    socket.open();
    connection.request(2026);
    connection.request(2016);
    socket.respond({ type: "projects", year: 2016, requestId: 1, data: [{ name: "stale" }] });
    assert.equal(rendered.length, 0);
    socket.respond({ type: "projects", year: 2016, requestId: 3, data: [{ name: "current" }] });
    assert.deepEqual(rendered, [{ year: 2016, projects: [{ name: "current" }] }]);
});

test("an older backend can load the current year during a rolling upgrade", () => {
    const { connection, sockets, rendered } = createHarness();
    connection.request(2025);
    const socket = sockets[0];
    socket.open();
    socket.respond({ type: "projects", year: "all", data: [] });
    assert.equal(rendered.length, 0);
    socket.respond({ type: "projects", year: 2025, data: [] });
    assert.deepEqual(rendered, [{ year: 2025, projects: [] }]);
});

test("temporary failures retry twice and permanent failure leaves a manual retry", () => {
    const { connection, sockets, statuses, runTimer } = createHarness();
    connection.request(2026);
    const socket = sockets[0];
    socket.open();
    const error = {
        type: "error", requestId: 1, code: "DATABASE_UNAVAILABLE",
        message: "Try again later.", retryable: true, retryAfterMs: 750,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        socket.respond(error);
        runTimer(750);
    }
    socket.respond(error);
    assert.equal(socket.sent.length, 3);
    assert.deepEqual(statuses.at(-1), { status: "error", detail: "Try again later." });
    connection.retry();
    const replacement = sockets.at(-1);
    assert.notEqual(replacement, socket);
    replacement.open();
    assert.deepEqual(replacement.sent, [{ type: "projects", year: 2026, requestId: 2 }]);
});

test("hanging handshakes exhaust a bounded reconnect budget and leave a manual retry", () => {
    const { connection, sockets, statuses, timers, runTimer } = createHarness();
    connection.request(2026);
    assert.deepEqual([...timers.values()].map((timer) => timer.delay).sort((a, b) => a - b), [8000, 40000]);
    runTimer(8000);
    assert.equal(sockets[0].readyState, 3);
    runTimer(1000);
    runTimer(8000);
    runTimer(1500);
    runTimer(8000);
    assert.equal(sockets.length, 3);
    assert.equal(statuses.at(-1).status, "error");
    assert.equal(timers.size, 0);
    connection.connect();
    assert.equal(sockets.length, 3, "Visibility/online callbacks must not reset a terminal failure");
    connection.retry();
    assert.equal(sockets.length, 4);
    sockets[3].open();
    assert.deepEqual(sockets[3].sent, [{ type: "projects", requestId: 2, year: 2026 }]);
});

test("the request deadline covers handshake, reconnect, and response waiting without being restarted", () => {
    const { connection, sockets, statuses, timers, runTimer } = createHarness();
    connection.request(2025);
    const originalDeadline = [...timers.entries()].find(([, timer]) => timer.delay === 40000)[0];
    sockets[0].open();
    sockets[0].close();
    runTimer(1000);
    sockets[1].open();
    assert(timers.has(originalDeadline));
    runTimer(40000);
    assert.equal(statuses.at(-1).status, "error");
    assert.equal(sockets[1].readyState, 3);
    assert.equal(timers.size, 0);
});

test("a response timeout discards the unresponsive socket instead of retrying on it", () => {
    const { connection, sockets, rendered, statuses, runTimer } = createHarness();
    connection.request(2025);
    const stale = sockets[0];
    stale.open();
    const oldMessage = stale.onmessage;
    const oldClose = stale.onclose;
    runTimer(12000);
    assert.equal(stale.readyState, 3);
    assert.equal(statuses.at(-1).status, "connecting");
    runTimer(1000);
    const current = sockets[1];
    current.open();
    assert.deepEqual(current.sent, [{ type: "projects", requestId: 1, year: 2025 }]);
    oldClose();
    oldMessage({ data: JSON.stringify({ type: "projects", requestId: 1, year: 2025, data: [{ name: "stale" }] }) });
    assert.equal(rendered.length, 0);
    current.respond({ type: "projects", requestId: 1, year: 2025, data: [{ name: "current" }] });
    assert.deepEqual(rendered, [{ year: 2025, projects: [{ name: "current" }] }]);
});

test("manual retry replaces a hanging connection and preserves only the latest requested year", () => {
    const { connection, sockets, rendered, timers } = createHarness();
    connection.request(2016);
    const old = sockets[0];
    const oldOpen = old.onopen;
    const oldTimeouts = [...timers.values()].map((timer) => timer.callback);
    connection.request(2026);
    connection.retry();
    const current = sockets[1];
    assert.equal(old.readyState, 3);
    current.open();
    for (const callback of oldTimeouts) callback();
    oldOpen();
    assert.deepEqual(current.sent, [{ type: "projects", requestId: 3, year: 2026 }]);
    current.respond({ type: "projects", year: "2026", data: [] });
    assert.deepEqual(rendered, [{ year: 2026, projects: [] }]);
    assert.equal(timers.size, 0);
});

test("a canceled response timeout cannot interrupt a newer same-socket request", () => {
    const { connection, sockets, statuses, timers } = createHarness();
    connection.request(2016);
    const socket = sockets[0];
    socket.open();
    const oldResponseTimeout = [...timers.values()].find((timer) => timer.delay === 12000).callback;
    connection.request(2026);
    oldResponseTimeout();
    assert.equal(socket.readyState, 1);
    assert.equal(statuses.at(-1).status, "loading");
    socket.respond({ type: "projects", year: 2026, requestId: 2, data: [] });
    assert.equal(statuses.at(-1).status, "ready");
});
