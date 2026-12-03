import test from "node:test";
import assert from "node:assert/strict";
import { getBackendPort, getBackendProxyTarget } from "./server-settings.js";
import viteConfig from "../vite.config.mjs";

test("development and preview backend targets follow PORT without exposing configuration to browsers", () => {
    assert.equal(getBackendPort({}), 3000);
    assert.equal(getBackendProxyTarget({ PORT: "4123" }), "http://127.0.0.1:4123");
    assert.equal(getBackendProxyTarget({ PORT: "4123", BACKEND_WS_TARGET: "https://example.com" }), "https://example.com/");
    for (const port of ["abc", "0", "-1", "65536", "3000.5"]) {
        assert.throws(() => getBackendPort({ PORT: port }), /PORT/);
    }
    for (const target of ["not a URL", "file:///project", "https://user:secret@example.com"]) {
        assert.throws(() => getBackendProxyTarget({ BACKEND_WS_TARGET: target }), /BACKEND_WS_TARGET/);
    }
});

test("both Vite development and preview proxy the same-origin WebSocket endpoint", () => {
    const previous = process.env.PORT;
    const previousTarget = process.env.BACKEND_WS_TARGET;
    try {
        process.env.PORT = "4123";
        delete process.env.BACKEND_WS_TARGET;
        const config = viteConfig({ mode: "test", command: "serve" });
        for (const context of [config.server, config.preview]) {
            assert.equal(context.proxy["/ws"].target, "http://127.0.0.1:4123");
            assert.equal(context.proxy["/ws"].ws, true);
        }
    } finally {
        if (previous === undefined) delete process.env.PORT;
        else process.env.PORT = previous;
        if (previousTarget === undefined) delete process.env.BACKEND_WS_TARGET;
        else process.env.BACKEND_WS_TARGET = previousTarget;
    }
});
