import { isTimelineYear } from "./timeline-years.js";
import { ProjectRequestError } from "./project-service.js";

export const MAX_REQUEST_BYTES = 4 * 1024;
const MAX_SEND_BUFFER = 2 * 1024 * 1024;

function terminateSafely(socket) {
    try { socket.terminate(); } catch { /* The connection is already gone. */ }
}

export function sendProjectMessage(socket, payload) {
    if (socket.readyState !== 1) return false;
    try {
        if (socket.bufferedAmount > MAX_SEND_BUFFER) {
            socket.close(1013, "Client is too slow");
            return false;
        }
        socket.send(JSON.stringify(payload), (error) => {
            if (error) terminateSafely(socket);
        });
        return true;
    } catch {
        terminateSafely(socket);
        return false;
    }
}

function errorMessage(error, request = {}) {
    return {
        type: "error",
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
        ...(request.requestId !== undefined ? { requestId: request.requestId } : {}),
        ...(request.year !== undefined ? { year: request.year ?? "all" } : {}),
    };
}

export function attachProjectSocket(socket, getProjects, {
    now = Date.now,
    burst = 12,
    requestsPerSecond = 4,
    onSocketError = () => {},
} = {}) {
    let tokens = burst;
    let lastRefill = now();
    let pending = null;
    let running = false;
    let closed = false;

    const replyError = (error, request) => sendProjectMessage(socket, errorMessage(error, request));

    socket.on("error", (error) => {
        // Protocol/transport errors are emitted outside the message callback.
        // Keep them local to this connection instead of crashing the process.
        try { onSocketError(error); } catch { /* Logging must not affect sockets. */ }
        terminateSafely(socket);
    });
    socket.on("close", () => { closed = true; pending = null; });

    async function drain() {
        running = true;
        while (pending && !closed && socket.readyState === 1) {
            const request = pending;
            pending = null;
            try {
                const projects = await getProjects(request.year);
                sendProjectMessage(socket, {
                    type: "projects",
                    year: request.year ?? "all",
                    data: projects,
                    ...(request.requestId !== undefined ? { requestId: request.requestId } : {}),
                });
            } catch (error) {
                replyError(error instanceof ProjectRequestError ? error : new ProjectRequestError(
                    "DATABASE_UNAVAILABLE", "Project data is temporarily unavailable.",
                    { retryable: true, retryAfterMs: 1000 }
                ), request);
            }
        }
        running = false;
    }

    socket.on("message", (rawData, isBinary = false) => {
        if (closed) return;
        let request = {};
        try {
            if (isBinary || Buffer.byteLength(rawData) > MAX_REQUEST_BYTES) {
                throw new ProjectRequestError("INVALID_REQUEST", "Send a small JSON text request.");
            }
            let message;
            try { message = JSON.parse(rawData.toString()); } catch {
                throw new ProjectRequestError("INVALID_JSON", "Request must contain valid JSON.");
            }
            if (!message || typeof message !== "object" || Array.isArray(message)) {
                throw new ProjectRequestError("INVALID_REQUEST", "Request must be a JSON object.");
            }
            if (Object.hasOwn(message, "requestId")) {
                if (!Number.isSafeInteger(message.requestId) || message.requestId < 1) {
                    throw new ProjectRequestError("INVALID_REQUEST_ID", "requestId must be a positive safe integer.");
                }
                request.requestId = message.requestId;
            }

            const currentTime = now();
            tokens = Math.min(burst, tokens + Math.max(0, currentTime - lastRefill) * requestsPerSecond / 1000);
            lastRefill = currentTime;
            if (tokens < 1) {
                throw new ProjectRequestError("RATE_LIMITED", "Please request project data less frequently.", {
                    retryable: true,
                    retryAfterMs: Math.ceil((1 - tokens) * 1000 / requestsPerSecond),
                });
            }
            tokens--;

            if (message.type !== "projects") {
                throw new ProjectRequestError("UNSUPPORTED_TYPE", "Unsupported message type.");
            }
            if (message.year === undefined || message.year === null || message.year === "" || message.year === "all") {
                request.year = null;
            } else if (isTimelineYear(message.year)) {
                request.year = Number(message.year);
            } else {
                throw new ProjectRequestError("INVALID_YEAR", "Requested year is outside the configured timeline.");
            }

            if (pending) {
                replyError(new ProjectRequestError("REQUEST_SUPERSEDED", "A newer project request replaced this request."), pending);
            }
            pending = request;
            if (!running) void drain();
        } catch (error) {
            replyError(error instanceof ProjectRequestError ? error : new ProjectRequestError(
                "INVALID_REQUEST", "Request could not be processed."
            ), request);
        }
    });
}
