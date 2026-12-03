export function getBackendPort(env = process.env) {
    const port = Number(env.PORT || 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new RangeError("PORT must be an integer between 1 and 65535.");
    }
    return port;
}

// This target is only consumed by the Vite server, never shipped to browsers.
export function getBackendProxyTarget(env = process.env) {
    if (!env.BACKEND_WS_TARGET) return `http://127.0.0.1:${getBackendPort(env)}`;

    let target;
    try {
        target = new URL(env.BACKEND_WS_TARGET);
    } catch {
        throw new TypeError("BACKEND_WS_TARGET must be an HTTP(S) or WS(S) URL.");
    }
    if (!["http:", "https:", "ws:", "wss:"].includes(target.protocol) || target.username || target.password) {
        throw new TypeError("BACKEND_WS_TARGET must be an HTTP(S) or WS(S) URL without credentials.");
    }
    return target.href;
}
