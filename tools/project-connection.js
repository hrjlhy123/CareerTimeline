const RESPONSE_TIMEOUT_MS = 12000;
const CONNECT_TIMEOUT_MS = 8000;
const REQUEST_DEADLINE_MS = 40000;
const MAX_REQUEST_RETRIES = 2;
const MAX_TRANSPORT_RETRIES = 2;

export function createProjectConnection({
    url,
    onProjects,
    onStatus,
    Socket = WebSocket,
    schedule = setTimeout,
    cancel = clearTimeout,
}) {
    let socket;
    let pending;
    let lastYear = "all";
    let nextRequestId = 0;
    let reconnectDelay = 1000;
    let idleReconnectAttempts = 0;
    let needsManualRetry = false;
    const timers = {};

    function clearTimer(name) {
        const timer = timers[name];
        delete timers[name];
        if (timer) cancel(timer.handle);
    }

    function setTimer(name, callback, delay) {
        clearTimer(name);
        const timer = {};
        timers[name] = timer;
        timer.handle = schedule(() => {
            // Cancellation alone is not enough when a callback is already queued.
            if (timers[name] !== timer) return;
            delete timers[name];
            callback();
        }, delay);
    }

    function clearRequestTimers() {
        for (const name of ["response", "retry", "deadline", "reconnect"]) clearTimer(name);
    }

    function discardSocket(connection = socket) {
        if (!connection) return;
        if (socket === connection) socket = undefined;
        clearTimer("connect");
        // Browser close/error/open callbacks can arrive after a replacement opens.
        connection.onopen = connection.onmessage = connection.onclose = connection.onerror = () => {};
        try { connection.close(); } catch { /* The transport is already gone. */ }
    }

    function failRequest(request, message) {
        if (pending !== request) return;
        pending = undefined;
        needsManualRetry = true;
        clearRequestTimers();
        discardSocket();
        onStatus("error", message);
    }

    function scheduleReconnect() {
        if (timers.reconnect || needsManualRetry) return;
        const request = pending;
        if (request) onStatus("connecting");
        setTimer("reconnect", () => {
            if (pending !== request || needsManualRetry) return;
            connect();
        }, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 1.5, 10000);
    }

    function failTransport(connection, message) {
        if (socket !== connection) return;
        clearTimer("response");
        clearTimer("retry");
        discardSocket(connection);
        const request = pending;
        if (request) {
            request.transportRetries++;
            if (request.transportRetries > MAX_TRANSPORT_RETRIES) {
                failRequest(request, message);
                return;
            }
        } else if (++idleReconnectAttempts > MAX_TRANSPORT_RETRIES) {
            return;
        }
        scheduleReconnect();
    }

    function armConnectTimeout(connection) {
        setTimer("connect", () => {
            if (socket === connection) failTransport(connection, "Could not connect to project data. Please retry.");
        }, CONNECT_TIMEOUT_MS);
    }

    function sendPending() {
        clearTimer("response");
        clearTimer("retry");
        const request = pending;
        const connection = socket;
        if (!request || connection?.readyState !== Socket.OPEN) return;

        onStatus("loading", request.year);
        try {
            connection.send(JSON.stringify({ type: "projects", requestId: request.id, year: request.year }));
        } catch {
            failTransport(connection, "Project data could not be sent. Please retry.");
            return;
        }
        setTimer("response", () => {
            if (pending === request && socket === connection) {
                failTransport(connection, "Project data took too long to load. Please retry.");
            }
        }, RESPONSE_TIMEOUT_MS);
    }

    function connect() {
        if (needsManualRetry) return;
        if (socket && (socket.readyState === Socket.OPEN || socket.readyState === (Socket.CONNECTING ?? 0))) return;
        discardSocket();

        let connection;
        try {
            connection = new Socket(url);
        } catch {
            failTransport(undefined, "Could not connect to project data. Please retry.");
            return;
        }
        socket = connection;
        armConnectTimeout(connection);

        connection.onopen = () => {
            if (socket !== connection) return;
            clearTimer("connect");
            clearTimer("reconnect");
            reconnectDelay = 1000;
            idleReconnectAttempts = 0;
            sendPending();
        };

        connection.onmessage = ({ data }) => {
            const request = pending;
            if (socket !== connection || !request) return;
            let response;
            try { response = JSON.parse(data); } catch { return; }
            if (!response) return;
            const isCurrent = response.requestId === request.id;
            // Older backends can only correlate successful responses by year.
            const isLegacySuccess = response.requestId == null && response.type === "projects";
            if (!isCurrent && !isLegacySuccess) return;

            const responseYear = response.year === "all" ? "all" : Number(response.year);
            if (response.type === "projects" && responseYear === request.year && Array.isArray(response.data)) {
                clearRequestTimers();
                pending = undefined;
                onProjects(responseYear, response.data);
                // Rendering a shared link can start another request for its year.
                if (request.id === nextRequestId) onStatus("ready");
            } else if (response.type === "error" && response.code !== "REQUEST_SUPERSEDED") {
                clearTimer("response");
                if (response.retryable && request.businessRetries < MAX_REQUEST_RETRIES) {
                    request.businessRetries++;
                    const delay = Math.max(250, Math.min(Number(response.retryAfterMs) || 750, 10000));
                    setTimer("retry", () => {
                        if (pending === request && socket === connection) sendPending();
                    }, delay);
                } else {
                    failRequest(request, response.message || "Projects could not be loaded.");
                }
            }
        };

        connection.onerror = () => {
            if (socket === connection) failTransport(connection, "Could not connect to project data. Please retry.");
        };
        connection.onclose = () => {
            if (socket === connection) failTransport(connection, "Connection to project data was lost. Please retry.");
        };
    }

    function request(year = "all") {
        clearRequestTimers();
        needsManualRetry = false;
        idleReconnectAttempts = 0;
        lastYear = year === "all" || year == null ? "all" : Number(year);
        const request = { id: ++nextRequestId, year: lastYear, businessRetries: 0, transportRetries: 0 };
        pending = request;
        setTimer("deadline", () => {
            failRequest(request, "Project data could not be loaded in time. Please retry.");
        }, REQUEST_DEADLINE_MS);

        if (socket?.readyState === Socket.OPEN) {
            sendPending();
        } else {
            onStatus("connecting");
            if (socket && socket.readyState === (Socket.CONNECTING ?? 0)) armConnectTimeout(socket);
            else connect();
        }
    }

    return {
        connect,
        request,
        retry() {
            clearRequestTimers();
            discardSocket();
            reconnectDelay = 1000;
            request(lastYear);
        },
    };
}
