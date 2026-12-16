import { initMapView } from "./analytics-map.js";
import { initVisitorHistory } from "./analytics-visitor-chart.js";
import { visitorDeviceLabels as deviceLabels } from "./analytics-visitor-sort.js";

const number = new Intl.NumberFormat("en");
const svgNamespace = "http://www.w3.org/2000/svg";
const crawlerLabels = new Map([
    ["known-crawler", "Known crawler"],
    ["suspected-automation", "Suspected automation"],
    ["manual", "Manual"],
]);
function locationName(location) {
    const { city, country } = location ?? {};
    return [city === country ? null : city, country].filter(Boolean).join(", ");
}

function deviceNames(devices) {
    const names = Array.isArray(devices)
        ? new Set(devices.map((device) => deviceLabels.get(device) ?? "Unknown"))
        : new Set();
    return [...deviceLabels.values()].filter((name) => names.has(name)).join(", ") || "Unknown";
}

function formatActiveTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    const wholeSeconds = Math.floor(seconds);
    if (wholeSeconds === 0) return "<1s";
    if (wholeSeconds < 60) return "~" + wholeSeconds + "s";

    const minutes = Math.floor(wholeSeconds / 60);
    if (minutes < 60) {
        const remainder = wholeSeconds % 60;
        return "~" + minutes + "m" + (remainder ? " " + remainder + "s" : "");
    }

    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return "~" + number.format(hours) + "h" + (remainder ? " " + remainder + "m" : "");
}

function renderVisitorBars(list, entries, formatValue, emptyMessage) {
    if (!entries.length) {
        const empty = document.createElement("li");
        empty.className = "visitor-chart-empty";
        empty.textContent = emptyMessage;
        list.replaceChildren(empty);
        return;
    }

    const max = Math.max(1, ...entries.map(({ value }) => value));
    list.replaceChildren(...entries.map(({ label, value }) => {
        const item = document.createElement("li");
        item.className = "visitor-chart-item";
        const name = document.createElement("span");
        name.textContent = label;
        const count = document.createElement("span");
        count.className = "visitor-chart-value";
        count.textContent = formatValue(value);
        const bar = document.createElement("progress");
        bar.className = "rank-bar";
        bar.max = max;
        bar.value = value;
        bar.setAttribute("aria-hidden", "true");
        item.append(name, count, bar);
        return item;
    }));
}

function drawMap(markers, selection, places, positionPin, onSelect) {
    selection.hidden = true;
    selection.textContent = "";
    const pins = places.map((place) => {
        const pin = document.createElementNS(svgNamespace, "g");
        const description = (locationName(place) || "Approximate location") + " · " +
            number.format(place.visits) + " visits · " + number.format(place.addresses) +
            (place.addresses === 1 ? " IP" : " IPs");
        pin.classList.add("geo-pin");
        pin.dataset.latitude = place.latitude;
        pin.dataset.longitude = place.longitude;
        positionPin(pin);
        pin.setAttribute("tabindex", "0");
        pin.setAttribute("role", "button");
        pin.setAttribute("aria-controls", "visitor-history-popover");
        pin.setAttribute("aria-label", description);
        pin.setAttribute("aria-pressed", "false");
        const title = document.createElementNS(svgNamespace, "title");
        title.textContent = description;
        const circle = document.createElementNS(svgNamespace, "circle");
        circle.setAttribute("r", String(Math.min(16, 6 + Math.log2(place.visits + 1))));
        pin.append(title, circle);

        function select() {
            onSelect(place, pin, description);
        }
        pin.addEventListener("click", select);
        pin.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            select();
        });
        return pin;
    });
    markers.replaceChildren(...pins);
}

export function initVisitorAnalytics({ request, messageFor, onSessionExpired, onStatsChanged, timeZone }) {
    const $ = (id) => document.getElementById(id);
    const form = $("visitor-filters");
    const search = form.elements.namedItem("search");
    const status = $("visitor-status");
    const table = $("visitor-table-wrap");
    const rows = $("visitor-rows");
    const sortButtons = table.querySelectorAll("[data-visitor-sort]");
    const resetSort = $("visitor-sort-reset");
    const charts = $("visitor-charts");
    const visitsChart = $("visitor-visits-chart");
    const devicesChart = $("visitor-devices-chart");
    const activeChart = $("visitor-active-chart");
    const pagination = $("visitor-pagination");
    const previous = $("visitor-prev");
    const next = $("visitor-next");
    const markers = $("visitor-markers");
    const selection = $("geo-selection");
    const count = $("geo-count");
    const empty = $("geo-empty");
    const mapView = initMapView({
        map: $("visitor-map"), zoomIn: $("geo-zoom-in"), zoomOut: $("geo-zoom-out"), reset: $("geo-zoom-reset"),
        onImageryReady() {
            $("geo-outline-credit").hidden = true;
            $("geo-satellite-credit").hidden = false;
        },
    });
    const cleanupForm = $("visitor-history-cleanup");
    const deleteDialog = $("visitor-delete-dialog");
    const ownerSettings = $("analytics-owner-ips");
    const ownerForm = $("owner-ip-form");
    const ownerInput = $("owner-ip-address");
    const ownerList = $("owner-ip-list");
    const ownerStatus = $("owner-ip-status");
    const ownerCurrentAddress = $("owner-ip-current-address");
    const ownerUseCurrent = $("owner-ip-use-current");
    const crawlerSettings = $("analytics-crawler-exclusions");
    const crawlerForm = $("crawler-exclusion-form");
    const crawlerInput = $("crawler-exclusion-address");
    const crawlerList = $("crawler-exclusion-list");
    const crawlerStatus = $("crawler-exclusion-status");
    const history = initVisitorHistory({
        request, messageFor, onSessionExpired, timeZone, formatActiveTime,
        deviceName: (device) => deviceLabels.get(device) ?? "Unknown",
    });
    let page = 1;
    let sort;
    let loading;
    let crawlerLoading;
    let searchQueued = false;
    let updating;
    let pendingDeletion;
    let date;
    const renderedRows = new Map();

    function setTimeZone(zone) {
        date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: zone });
        $("visitor-last-seen").textContent = "Last seen (" + zone + ")";
        for (const time of rows.querySelectorAll("time[datetime]")) time.textContent = date.format(new Date(time.dateTime));
        history.setTimeZone(zone);
    }
    setTimeZone(timeZone);

    function resetContent() {
        history.close();
        table.hidden = true;
        renderedRows.clear();
        rows.replaceChildren();
        charts.hidden = true;
        for (const list of [visitsChart, devicesChart, activeChart]) list.replaceChildren();
        pagination.hidden = true;
        $("visitor-page-label").textContent = "";
        count.hidden = true;
        count.textContent = "";
        empty.hidden = true;
        empty.textContent = "";
        drawMap(markers, selection, [], mapView.positionPin);
    }

    async function updateVisitors({ endpoint, data, button, action, success, focusIp, feedback, invalid, refresh }) {
        if (updating) return;
        const controller = new AbortController();
        updating = controller;
        button.disabled = true;
        if (feedback) feedback.textContent = "Saving…";
        try {
            const result = await request(endpoint, { data, signal: controller.signal });
            if (controller.signal.aborted) return;
            const notice = success(result);
            if (feedback) feedback.textContent = notice;
            await Promise.all([load(feedback ? "" : notice, focusIp), refresh?.(result, notice)]);
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error.status === 401) onSessionExpired();
            else (feedback ?? status).textContent = (error.status === 400 && invalid) || messageFor(error, action);
        } finally {
            if (updating === controller) updating = null;
            if (button.isConnected) button.disabled = false;
        }
    }

    function changeOwnerIp(data, button) {
        void updateVisitors({
            endpoint: "/owner-ips",
            data,
            button,
            action: data.excluded ? "exclude this IP" : "remove this IP exclusion",
            feedback: ownerStatus,
            refresh: onStatsChanged,
            success({ ip }) {
                if (data.excluded && !data.current) ownerInput.value = "";
                return data.excluded ? "Excluded " + ip + "." : "Removed the exclusion for " + ip + ".";
            },
        });
    }

    function renderOwnerIps({ ownerIps, currentIp }) {
        ownerSettings.hidden = !Array.isArray(ownerIps);
        if (ownerSettings.hidden) return;
        const currentExcluded = ownerIps.includes(currentIp);
        ownerCurrentAddress.textContent = currentIp
            ? "Current IP " + currentIp + (currentExcluded ? " (excluded)" : "")
            : "A public IP could not be detected for your connection.";
        ownerUseCurrent.hidden = !currentIp;
        ownerUseCurrent.dataset.excluded = String(currentExcluded);
        ownerUseCurrent.textContent = currentExcluded ? "Remove current IP exclusion" : "Exclude current IP";
        ownerList.replaceChildren(...ownerIps.map((ip) => {
            const item = document.createElement("li");
            const address = document.createElement("code");
            address.textContent = ip;
            item.append(address);
            if (ip === currentIp) return item;
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "quiet-button visitor-action";
            remove.textContent = "Remove";
            remove.setAttribute("aria-label", "Remove exclusion for " + ip);
            remove.addEventListener("click", () => changeOwnerIp({ ip, excluded: false }, remove));
            item.append(remove);
            return item;
        }));
        ownerList.hidden = !ownerIps.length;
    }

    function changeCrawlerExclusion(target, excluded, button) {
        const fromList = crawlerList.contains(button);
        void updateVisitors({
            endpoint: "/crawler-exclusions",
            data: { target, excluded },
            button,
            action: excluded ? "exclude this address" : "restore this address",
            feedback: crawlerStatus,
            invalid: fromList ? undefined : "Enter a public IPv4 or IPv6 address.",
            success({ target: savedTarget }) {
                if (!fromList && crawlerInput.value.trim() === target) crawlerInput.value = "";
                return (excluded ? "Excluded " : "Restored ") + savedTarget + ".";
            },
            refresh({ target: savedTarget }, notice) {
                return Promise.all([
                    loadCrawlerExclusions({ focusTarget: fromList ? savedTarget : undefined, notice }),
                    onStatsChanged(),
                ]);
            },
        });
    }

    function renderCrawlerExclusions(entries, focusTarget) {
        let focusButton;
        const restoreFocus = focusTarget &&
            (document.activeElement === document.body || crawlerList.contains(document.activeElement));
        crawlerList.replaceChildren(...entries.map(({ target, kind, excluded }) => {
            const item = document.createElement("li");
            const address = document.createElement("code");
            address.textContent = target;
            const label = document.createElement("span");
            label.textContent = crawlerLabels.get(kind);
            const state = document.createElement("span");
            state.textContent = excluded ? "Excluded" : "Included";
            const toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "quiet-button visitor-action";
            toggle.textContent = excluded ? "Restore" : "Exclude";
            toggle.setAttribute("aria-label", toggle.textContent + " " + target);
            toggle.addEventListener("click", () => changeCrawlerExclusion(target, !excluded, toggle));
            if (target === focusTarget) focusButton = toggle;
            item.append(address, label, state, toggle);
            return item;
        }));
        crawlerList.hidden = !entries.length;
        if (restoreFocus && crawlerSettings.open) (focusButton ?? crawlerInput).focus();
    }

    async function loadCrawlerExclusions({ focusTarget, notice = "" } = {}) {
        crawlerLoading?.abort();
        const controller = new AbortController();
        crawlerLoading = controller;
        crawlerStatus.textContent = notice || "Loading exclusions…";
        try {
            const { entries } = await request("/crawler-exclusions", { signal: controller.signal });
            if (controller.signal.aborted) return;
            renderCrawlerExclusions(entries, focusTarget);
            crawlerStatus.textContent = notice;
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error.status === 401) onSessionExpired();
            else crawlerStatus.textContent = [notice, messageFor(error, "load crawler exclusions")].filter(Boolean).join(" ");
        } finally {
            if (crawlerLoading === controller) crawlerLoading = null;
        }
    }

    function confirmDeletion(data, description, button) {
        if (updating) return;
        history.close();
        pendingDeletion = { data, button };
        $("visitor-delete-description").textContent = description;
        deleteDialog.returnValue = "cancel";
        deleteDialog.showModal();
    }

    function renderCharts(data) {
        charts.hidden = !data;
        if (!data) return;
        const visits = data.visits.map(({ ip, visits }) => ({ label: ip, value: visits }));
        const devices = data.devices.map(({ device, ips }) => ({ label: deviceLabels.get(device) ?? "Unknown", value: ips }))
            .sort((first, second) => second.value - first.value || first.label.localeCompare(second.label));
        const activeTime = data.activeTime.map(({ ip, activeSeconds }) => ({ label: ip, value: activeSeconds }));
        renderVisitorBars(visitsChart, visits, (value) => number.format(value), "No matching visits.");
        renderVisitorBars(devicesChart, devices, (value) => number.format(value), "No matching devices.");
        renderVisitorBars(activeChart, activeTime, formatActiveTime, "No active time recorded.");
    }

    function renderTable(data, notice, focusIp, range) {
        renderOwnerIps(data);
        renderCharts(data.charts);
        renderedRows.clear();
        let focusButton;
        const newRows = data.rows.map((visitor) => {
            const row = document.createElement("tr");
            renderedRows.set(visitor.ip, { row, location: visitor.visits > 0 ? visitor.location : null });
            const address = document.createElement("code");
            address.textContent = visitor.ip;
            const ipCell = row.insertCell();
            if (visitor.visits > 0) {
                const trigger = document.createElement("button");
                trigger.type = "button";
                trigger.className = "visitor-history-trigger";
                trigger.setAttribute("aria-label", "Visit history for " + visitor.ip);
                trigger.setAttribute("aria-controls", "visitor-history-popover");
                trigger.setAttribute("aria-expanded", "false");
                trigger.append(address);
                ipCell.append(trigger);
                history.bindRow(row, trigger, visitor.ip, range);
            } else ipCell.append(address);
            const trafficLabel = crawlerLabels.get(visitor.trafficClass);
            if (trafficLabel) {
                const traffic = document.createElement("small");
                traffic.className = "visitor-traffic-class";
                traffic.textContent = trafficLabel;
                ipCell.append(traffic);
            }
            row.insertCell().textContent = locationName(visitor.location) || "Unknown";
            row.insertCell().textContent = number.format(visitor.visits);
            row.insertCell().textContent = deviceNames(visitor.devices);

            const activeTime = row.insertCell();
            activeTime.className = "visitor-active-time";
            const total = document.createElement("span");
            total.textContent = formatActiveTime(visitor.activeSeconds) ?? "Unknown";
            activeTime.append(total);
            const lastVisitTime = formatActiveTime(visitor.lastVisitSeconds);
            if (lastVisitTime !== null) {
                const detail = document.createElement("small");
                detail.textContent = "Last visit " + lastVisitTime;
                activeTime.append(detail);
            }

            const lastSeen = row.insertCell();
            const timestamp = visitor.lastSeenAt && new Date(visitor.lastSeenAt);
            if (timestamp && Number.isFinite(timestamp.getTime())) {
                const time = document.createElement("time");
                time.dateTime = timestamp.toISOString();
                time.textContent = date.format(timestamp);
                lastSeen.append(time);
            } else lastSeen.textContent = "—";

            const arrival = row.insertCell();
            arrival.className = "visitor-arrival";
            const source = document.createElement("span");
            source.textContent = visitor.lastArrival?.sourceDomain ?? "Direct";
            const entry = document.createElement("small");
            const project = visitor.lastArrival?.entryProject;
            entry.textContent = project === null ? "Homepage" : project ?? "—";
            arrival.append(source, entry);

            const access = document.createElement("span");
            access.className = visitor.blocked ? "visitor-access is-blocked" : "visitor-access";
            const ownIp = visitor.ip === data.currentIp;
            access.textContent = visitor.blocked ? "Blocked" : ownIp ? "Your IP" : "Allowed";
            row.insertCell().append(access);

            const actions = document.createElement("div");
            actions.className = "visitor-row-actions";
            row.insertCell().append(actions);
            if (visitor.blocked || (data.currentIp && !ownIp)) {
                const blocked = !visitor.blocked;
                const button = document.createElement("button");
                button.type = "button";
                button.className = visitor.blocked ? "quiet-button visitor-action" : "quiet-button visitor-action block-action";
                button.textContent = visitor.blocked ? "Unblock" : "Block";
                button.setAttribute("aria-label", button.textContent + " " + visitor.ip);
                button.addEventListener("click", () => void updateVisitors({
                    endpoint: "/visitors/block",
                    data: { ip: visitor.ip, blocked },
                    button,
                    action: blocked ? "block this IP" : "unblock this IP",
                    success: () => (blocked ? "Blocked " : "Unblocked ") + visitor.ip + ".",
                    focusIp: visitor.ip,
                }));
                if (visitor.ip === focusIp) focusButton = button;
                actions.append(button);
            }
            if (visitor.visits > 0) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "quiet-button visitor-action block-action";
                button.textContent = "Delete history";
                button.setAttribute("aria-label", "Delete history for " + visitor.ip);
                button.addEventListener("click", () => confirmDeletion(
                    { ip: visitor.ip }, "Remove all recorded visits from " + visitor.ip + ".", button,
                ));
                actions.append(button);
            }
            return row;
        });
        rows.replaceChildren(...newRows);
        table.hidden = !newRows.length;
        pagination.hidden = !newRows.length;
        const first = (page - 1) * data.pageSize + 1;
        previous.disabled = page <= 1;
        next.disabled = first + data.rows.length > data.total;
        $("visitor-page-label").textContent = newRows.length
            ? number.format(first) + "–" + number.format(first + newRows.length - 1) + " of " + number.format(data.total) + " IPs"
            : "";
        status.textContent = [
            notice,
            !newRows.length && "No visitor IPs match these filters.",
            !data.currentIp && "A public administrator IP is required to block addresses.",
        ].filter(Boolean).join(" ");
        focusButton?.focus();
    }

    function openMapHistory(place, pin, description, filters) {
        if (loading) return;
        const query = new URLSearchParams(filters);
        query.set("latitude", String(place.latitude));
        query.set("longitude", String(place.longitude));
        let tableRequest;

        function highlight(ip) {
            for (const [address, { row, location }] of renderedRows) {
                const matches = location?.latitude === place.latitude && location?.longitude === place.longitude;
                row.classList.toggle("is-map-match", matches);
                row.classList.toggle("is-map-active", matches && address === ip);
            }
        }

        async function selectIp(entry) {
            tableRequest?.abort();
            highlight(entry?.ip);
            if (!entry) return;
            const { ip, tablePage } = entry;
            if (renderedRows.has(ip) || tablePage === page) return;
            const current = new AbortController();
            tableRequest = current;
            const tableQuery = new URLSearchParams(filters);
            tableQuery.set("page", String(tablePage));
            try {
                const data = await request("/visitors?" + tableQuery, { signal: current.signal });
                if (current.signal.aborted) return;
                page = tablePage;
                renderTable(data, "", undefined, filters.get("range"));
                highlight(ip);
            } catch (error) {
                if (current.signal.aborted) return;
                if (error.status === 401) onSessionExpired();
                else status.textContent = messageFor(error, "show the corresponding IP row");
            }
        }

        history.openLocation(pin, query, selectIp, () => {
            tableRequest?.abort();
            selection.hidden = true;
            for (const { row } of renderedRows.values()) row.classList.remove("is-map-match", "is-map-active");
        });
        selection.textContent = description;
        selection.hidden = false;
    }

    function render(data, notice, focusIp, filters) {
        history.close();
        renderTable(data, notice, focusIp, filters.get("range"));

        drawMap(markers, selection, data.places, mapView.positionPin, (place, pin, description) =>
            openMapHistory(place, pin, description, filters));
        mapView.loadImagery();
        count.hidden = !data.places.length;
        count.textContent = data.mapTruncated
            ? number.format(data.places.length) + " busiest locations"
            : number.format(data.places.length) + (data.places.length === 1 ? " location" : " locations");
        empty.hidden = Boolean(data.places.length);
        empty.textContent = data.geoConfigured
            ? "No mapped locations match these filters."
            : "IP geolocation data is unavailable.";
    }

    async function load(notice = "", focusIp) {
        loading?.abort();
        history.close();
        searchQueued = false;
        const controller = new AbortController();
        loading = controller;
        const query = new URLSearchParams(new FormData(form));
        query.set("page", String(page));
        if (sort) {
            query.set("sort", sort.column);
            query.set("direction", sort.direction);
        }
        status.textContent = "Loading visitor IPs…";

        try {
            const data = await request("/visitors?" + query, { signal: controller.signal });
            if (controller.signal.aborted || searchQueued) return;
            const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
            if (page > lastPage) {
                page = lastPage;
                await load(notice, focusIp);
                return;
            }
            render(data, notice, focusIp, query);
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error.status === 401) onSessionExpired();
            else if (!searchQueued) {
                resetContent();
                status.textContent = messageFor(error, "load visitor IPs");
            }
        } finally {
            if (loading === controller) {
                loading = null;
                if (searchQueued) await load(notice, focusIp);
            }
        }
    }

    function applyFilters() {
        page = 1;
        void load();
    }

    function setSort(nextSort) {
        sort = nextSort?.column === "visits" && nextSort.direction === "desc" ? undefined : nextSort;
        page = 1;
        resetSort.disabled = !sort;
        const column = sort?.column ?? "visits";
        const ariaDirection = sort?.direction === "asc" ? "ascending" : "descending";
        for (const button of sortButtons) {
            const header = button.closest("th");
            if (button.dataset.visitorSort === column) header.setAttribute("aria-sort", ariaDirection);
            else header.removeAttribute("aria-sort");
        }
    }

    for (const button of sortButtons) {
        button.addEventListener("click", () => {
            const column = button.dataset.visitorSort;
            const selectedColumn = sort?.column ?? "visits";
            const currentDirection = sort?.direction ?? "desc";
            const direction = column === selectedColumn && currentDirection === "asc" ? "desc" : "asc";
            setSort({ column, direction });
            void load();
        });
    }
    resetSort.addEventListener("click", () => {
        setSort();
        const focus = table.hidden ? search : table.querySelector('[data-visitor-sort="visits"]');
        focus.focus({ preventScroll: true });
        void load();
    });

    form.addEventListener("submit", (event) => {
        event.preventDefault();
        applyFilters();
    });
    ownerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        changeOwnerIp({ ip: ownerInput.value.trim(), excluded: true }, event.submitter ?? ownerForm.querySelector("button"));
    });
    ownerUseCurrent.addEventListener("click", () => {
        changeOwnerIp({ current: true, excluded: ownerUseCurrent.dataset.excluded !== "true" }, ownerUseCurrent);
    });
    crawlerSettings.addEventListener("toggle", () => {
        if (crawlerSettings.open) void loadCrawlerExclusions();
    });
    crawlerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const button = event.submitter ?? crawlerForm.querySelector("button");
        changeCrawlerExclusion(crawlerInput.value.trim(), button.value !== "restore", button);
    });
    search.addEventListener("input", () => {
        page = 1;
        // Keep one search in flight and apply the latest input when it finishes.
        if (loading) searchQueued = true;
        else void load();
    });
    form.addEventListener("change", (event) => {
        if (event.target !== search) applyFilters();
    });
    cleanupForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const age = cleanupForm.elements.namedItem("olderThan");
        if (!age.value) return;
        confirmDeletion({ olderThan: age.value }, "Remove recorded visits older than " +
            age.selectedOptions[0].textContent + ".", event.submitter ?? cleanupForm.querySelector("button"));
    });
    deleteDialog.addEventListener("close", () => {
        const deletion = pendingDeletion;
        pendingDeletion = null;
        if (deleteDialog.returnValue !== "delete" || !deletion) return;
        void updateVisitors({
            ...deletion,
            endpoint: "/visitors/history/delete",
            action: "delete visit history",
            success: ({ deletedCount }) => number.format(deletedCount) +
                (deletedCount === 1 ? " visit deleted." : " visits deleted."),
        });
    });
    previous.addEventListener("click", () => { page--; void load(); });
    next.addEventListener("click", () => { page++; void load(); });

    return {
        load,
        setTimeZone,
        clear() {
            loading?.abort();
            crawlerLoading?.abort();
            updating?.abort();
            loading = null;
            crawlerLoading = null;
            searchQueued = false;
            updating = null;
            setSort();
            pendingDeletion = null;
            if (deleteDialog.open) deleteDialog.close("cancel");
            form.reset();
            cleanupForm.reset();
            ownerForm.reset();
            ownerSettings.hidden = true;
            ownerSettings.open = false;
            ownerCurrentAddress.textContent = ownerStatus.textContent = "";
            ownerList.replaceChildren();
            crawlerSettings.open = false;
            crawlerForm.reset();
            crawlerList.replaceChildren();
            crawlerList.hidden = true;
            crawlerStatus.textContent = "";
            status.textContent = "";
            resetContent();
            mapView.reset();
        },
    };
}
