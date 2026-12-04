const svgNamespace = "http://www.w3.org/2000/svg";
const MINUTE = 60_000;
const countFormat = new Intl.NumberFormat("en");

function textElement(name, text, className) {
    const element = document.createElement(name);
    element.textContent = text;
    if (className) element.className = className;
    return element;
}

function svgElement(name, attributes, text) {
    const element = document.createElementNS(svgNamespace, name);
    for (const [attribute, value] of Object.entries(attributes)) element.setAttribute(attribute, value);
    if (text !== undefined) element.textContent = text;
    return element;
}

function bucketFormatter(timeZone, includeDate) {
    return new Intl.DateTimeFormat("en", {
        timeZone, hour: "numeric", minute: "2-digit",
        ...(includeDate && { month: "short", day: "numeric" }),
    });
}

function intervalLabel(minutes) {
    if (minutes < 60) return minutes + "-minute intervals";
    if (minutes < 1440) return minutes / 60 + "-hour intervals";
    return minutes / 1440 + "-day intervals";
}

function entryLabel(project, known = project !== undefined) {
    return !known ? "Entry unknown" : project ?? "Homepage";
}

function visitEntry(visit) {
    return entryLabel(visit.arrival?.entryProject);
}

function measuredSeconds(seconds) {
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function durationCell(seconds, barMax, formatActiveTime) {
    const duration = document.createElement("div");
    duration.className = "visitor-history-duration";
    const value = formatActiveTime(seconds);
    if (value !== null) {
        const track = document.createElement("span");
        track.className = "visitor-history-duration-track";
        track.setAttribute("aria-hidden", "true");
        const bar = document.createElement("span");
        bar.className = "visitor-history-duration-bar";
        bar.style.width = Math.min(100, seconds / barMax * 100) + "%";
        track.append(bar);
        duration.append(track);
    }
    duration.append(textElement("span", value ?? "Unknown"));
    return duration;
}

function drawVisitOverview({ plot, buckets, selected, intervalMinutes, timeZone, selectBucket }) {
    const width = Math.max(225, plot.clientWidth);
    const height = 174;
    const left = 38;
    const right = width - 10;
    const top = 11;
    const baseline = height - 29;
    const interval = intervalMinutes * MINUTE;
    const start = buckets[0].timestamp;
    const finish = buckets.at(-1).timestamp + interval;
    const span = finish - start;
    const x = (timestamp) => left + (right - left) * (timestamp - start) / span;
    const step = Math.max(1, Math.ceil(Math.max(...buckets.map(({ count }) => count)) / 3));
    const y = (count) => baseline - (baseline - top) * count / (step * 3);
    const svg = svgElement("svg", {
        viewBox: "0 0 " + width + " " + height, height, role: "group", "aria-label": "Visits over time",
    });

    const number = new Intl.NumberFormat("en", { notation: "compact" });
    for (let tick = 0; tick <= 3; tick++) {
        const count = tick * step;
        const yy = y(count);
        svg.append(
            svgElement("line", { x1: left, x2: right, y1: yy, y2: yy, class: "chart-grid" }),
            svgElement("text", { x: left - 7, y: yy + 4, "text-anchor": "end", class: "chart-label" }, number.format(count)),
        );
    }

    const calendar = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "short" });
    const multiDay = calendar.format(start) !== calendar.format(finish);
    const formatter = bucketFormatter(timeZone, multiDay);
    const slots = Math.round(span / interval);
    const tickCount = Math.min(slots + 1, Math.max(2, Math.min(5, Math.floor((right - left) / (multiDay ? 112 : 76)))));
    for (let tick = 0; tick < tickCount; tick++) {
        const time = start + Math.round(slots * tick / (tickCount - 1)) * interval;
        const anchor = tick === 0 ? "start" : tick === tickCount - 1 ? "end" : "middle";
        svg.append(svgElement("text", {
            x: x(time), y: height - 8, "text-anchor": anchor, class: "chart-label",
        }, formatter.format(time)));
    }

    const slotWidth = (right - left) / slots;
    const barWidth = Math.min(48, slotWidth * .72);
    const bands = buckets.map(({ timestamp, count }, index) => {
        const startX = x(timestamp);
        const isSelected = index === selected;
        const label = formatter.formatRange(timestamp, timestamp + interval) + " · " +
            countFormat.format(count) + (count === 1 ? " visit" : " visits");
        const button = svgElement("g", {
            class: "visitor-history-bucket", transform: "translate(" + startX + " 0)",
            role: "button", tabindex: index === (selected ?? 0) ? "0" : "-1",
            "aria-pressed": String(isSelected), "aria-label": label,
        });
        button.append(
            svgElement("title", {}, label),
            svgElement("rect", { width: slotWidth, y: top, height: baseline - top, class: "visitor-history-band" }),
            svgElement("rect", { x: (slotWidth - barWidth) / 2, width: barWidth, y: y(count),
                height: baseline - y(count), rx: Math.min(2, barWidth / 2), class: "visitor-history-bar" }),
        );
        button.addEventListener("click", () => selectBucket(index));
        button.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                selectBucket(index);
                return;
            }
            const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buckets.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            bands[Math.min(buckets.length - 1, Math.max(0, next))].focus();
        });
        return button;
    });
    svg.append(...bands);
    plot.replaceChildren(svg);
    return (index) => {
        for (const [position, button] of bands.entries()) {
            button.setAttribute("aria-pressed", String(position === index));
            button.setAttribute("tabindex", position === (index ?? 0) ? "0" : "-1");
        }
    };
}

export function initVisitorHistory({ request, messageFor, onSessionExpired, timeZone, formatActiveTime, deviceName }) {
    const $ = (id) => document.getElementById("visitor-history-" + id);
    const popup = $("popover");
    const root = popup.closest(".visitor-panel");
    const plot = $("plot");
    const content = $("content");
    const intervalVisits = $("interval-visits");
    const startColumn = $("start-column");
    const rows = $("rows");
    const detail = $("detail");
    const status = $("status");
    const retry = $("retry");
    const newer = $("newer");
    const older = $("older");
    const pagination = $("pagination");
    const locationPicker = $("location");
    const locationIp = $("location-ip");
    const locationPages = $("location-pages");
    const locationPrevious = $("location-prev");
    const locationNext = $("location-next");
    let active;
    let openTimer;
    let closeTimer;
    let controller;
    let page;
    let retryLoad;
    let buckets = [];
    let bucketIndex;
    let intervalMinutes;
    let entries = [];
    let visits = [];
    let selected;
    let maxVisibleSeconds;
    let markBucket;
    let chartWidth;

    function close(restoreFocus = false) {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        if (!active) return;
        const { row, trigger, location } = active;
        active = undefined;
        controller?.abort();
        row?.classList.remove("is-history-open");
        trigger.setAttribute(location ? "aria-pressed" : "aria-expanded", "false");
        popup.hidden = true;
        location?.onClose();
        if (restoreFocus) trigger.focus();
    }

    function highlightRow(index) {
        for (const [position, row] of Array.from(rows.children).entries()) {
            row.classList.toggle("is-selected", position === index);
            row.querySelector("button").setAttribute("aria-pressed", String(position === index));
        }
    }

    function showVisit(index) {
        selected = index;
        highlightRow(index);
        const visit = visits[index];
        const heading = textElement("h4", "Selected visit");
        heading.id = "visitor-history-detail-heading";
        const summary = document.createElement("div");
        summary.className = "visitor-history-summary";
        const time = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "medium" });
        const datetime = textElement("time", time.format(visit.timestamp));
        datetime.dateTime = new Date(visit.timestamp).toISOString();
        summary.append(datetime, textElement("strong", formatActiveTime(visit.visibleSeconds) ?? "Duration unknown"));
        const source = visit.arrival?.sourceDomain ?? "Direct";
        const metadata = document.createElement("p");
        metadata.className = "visitor-history-meta";
        metadata.append(textElement("span", deviceName(visit.device)), " · ", textElement("span", source),
            " · ", textElement("span", visitEntry(visit)));
        detail.replaceChildren(heading, summary, metadata);
        detail.hidden = false;
        if (!visit.pageSegments.length) {
            detail.append(textElement("p", "Page breakdown not recorded.", "visitor-history-detail-note"));
            return;
        }

        const list = document.createElement("ol");
        list.className = "visitor-history-segments";
        for (const segment of visit.pageSegments) {
            const row = document.createElement("li");
            const label = segment.name ?? (segment.year == null ? "Homepage" : segment.year + " Project menu");
            row.append(textElement("span", label),
                textElement("span", formatActiveTime(segment.visibleSeconds) ?? "Unknown"));
            list.append(row);
        }
        detail.append(textElement("p", "Page time", "visitor-history-segment-heading"), list);
    }

    function showEntry(index) {
        highlightRow(index);
        const entry = entries[index];
        const heading = textElement("h4", "Selected entry");
        heading.id = "visitor-history-detail-heading";
        const summary = document.createElement("div");
        summary.className = "visitor-history-summary";
        summary.append(textElement("span", entryLabel(entry.entryProject, entry.entryKnown)),
            textElement("strong", formatActiveTime(entry.activeSeconds) ?? "Duration unknown"));
        const visits = countFormat.format(entry.visits) + (entry.visits === 1 ? " visit" : " visits");
        const timed = countFormat.format(entry.timedVisits) + " with measured time";
        detail.replaceChildren(heading, summary, textElement("p", visits + " · " + timed, "visitor-history-meta"));
        detail.hidden = false;
    }

    function renderEntries() {
        const maximum = Math.max(1, ...entries.map(({ activeSeconds }) => activeSeconds ?? 0));
        const total = entries.reduce((sum, { visits }) => sum + visits, 0);
        $("window").textContent = "All entries";
        $("count").textContent = countFormat.format(total) + (total === 1 ? " visit" : " visits");
        startColumn.hidden = pagination.hidden = true;
        rows.replaceChildren(...entries.map((entry, index) => {
            const row = document.createElement("tr");
            const trigger = textElement("button", entryLabel(entry.entryProject, entry.entryKnown), "visitor-history-entry-select");
            trigger.type = "button";
            row.insertCell().append(trigger);
            row.insertCell().append(durationCell(entry.activeSeconds, maximum, formatActiveTime));
            row.addEventListener("click", () => showEntry(index));
            return row;
        }));
        intervalVisits.hidden = !entries.length;
        status.hidden = Boolean(entries.length);
        if (entries.length) {
            rows.closest(".visitor-history-table-wrap").scrollTop = 0;
            showEntry(0);
        } else {
            status.textContent = "No entries match the selected period.";
        }
    }

    function renderWindowLabel() {
        const start = buckets[bucketIndex].timestamp;
        const end = start + intervalMinutes * MINUTE;
        const calendar = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "short" });
        const includeDate = calendar.format(start) !== calendar.format(end) ||
            calendar.format(start) !== calendar.format(buckets[0].timestamp) ||
            calendar.format(start) !== calendar.format(buckets.at(-1).timestamp);
        $("window").textContent = bucketFormatter(timeZone, includeDate).formatRange(start, end);
    }

    function renderRows() {
        startColumn.hidden = false;
        const time = new Intl.DateTimeFormat("en", { timeZone, hour: "numeric", minute: "2-digit", second: "2-digit" });
        const barMax = Math.max(1, maxVisibleSeconds ?? 0);
        rows.replaceChildren(...visits.map((visit, index) => {
            const row = document.createElement("tr");
            const label = time.format(visit.timestamp);
            const entry = visitEntry(visit);
            const trigger = textElement("button", label, "visitor-history-visit-select");
            trigger.type = "button";
            trigger.setAttribute("aria-pressed", "false");
            trigger.setAttribute("aria-label", "Select visit at " + label + " · " + entry);
            row.insertCell().append(trigger);
            const entryCell = row.insertCell();
            entryCell.className = "visitor-history-entry";
            entryCell.textContent = entry;
            row.insertCell().append(durationCell(visit.visibleSeconds, barMax, formatActiveTime));
            row.addEventListener("click", () => showVisit(index));
            return row;
        }));
    }

    function renderChart() {
        if (!buckets.length || !plot.clientWidth || popup.hidden) return;
        chartWidth = plot.clientWidth;
        markBucket = drawVisitOverview({
            plot, buckets, selected: bucketIndex, timeZone, intervalMinutes, selectBucket,
        });
    }

    function selectBucket(index) {
        if (!active || index === bucketIndex) return;
        active.pinned = true;
        bucketIndex = index;
        markBucket?.(index);
        void load(1);
    }

    function startLoad(message, retryAction) {
        controller?.abort();
        const current = new AbortController();
        controller = current;
        retryLoad = retryAction;
        status.hidden = false;
        intervalVisits.hidden = detail.hidden = true;
        status.textContent = message;
        retry.hidden = true;
        popup.setAttribute("aria-busy", "true");
        return current;
    }

    function finishLoad(current) {
        if (controller === current && !current.signal.aborted) popup.setAttribute("aria-busy", "false");
    }

    function showLoadError(current, error, action) {
        if (current.signal.aborted) return;
        if (error.status === 401) onSessionExpired();
        else {
            status.textContent = messageFor(error, action);
            retry.hidden = false;
        }
    }

    async function load(nextPage) {
        const current = startLoad("Loading visits…", () => load(nextPage));
        const query = new URLSearchParams({ ip: active.ip, range: active.range });
        try {
            if (!buckets.length) {
                const overview = await request("/visitors/history/overview?" + query, { signal: current.signal });
                if (current.signal.aborted) return;
                intervalMinutes = overview.intervalMinutes;
                entries = overview.entries;
                buckets = overview.buckets.map(({ start, count }) => ({ start, timestamp: Date.parse(start), count }))
                    .filter(({ timestamp, count }) => Number.isFinite(timestamp) && count > 0);
                if (!buckets.length) {
                    status.textContent = "No visits match the selected period.";
                    return;
                }
                $("interval").textContent = intervalLabel(intervalMinutes);
                content.hidden = false;
                renderChart();
            }
            if (bucketIndex === null) {
                renderEntries();
                return;
            }
            query.set("page", String(nextPage));
            query.set("bucket", buckets[bucketIndex].start);
            query.set("minutes", String(intervalMinutes));
            const data = await request("/visitors/history?" + query, { signal: current.signal });
            if (current.signal.aborted) return;
            const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
            if (nextPage > lastPage) return void load(lastPage);
            page = nextPage;
            visits = data.visits.map((visit) => ({
                ...visit,
                timestamp: Date.parse(visit.seenAt),
                visibleSeconds: measuredSeconds(visit.visibleSeconds),
                pageSegments: (visit.pageSegments ?? []).slice().sort((a, b) => a.segment - b.segment),
            })).filter(({ timestamp }) => Number.isFinite(timestamp)).sort((a, b) => a.timestamp - b.timestamp);

            selected = visits.length - 1;
            maxVisibleSeconds = measuredSeconds(data.maxVisibleSeconds) ??
                Math.max(0, ...visits.map(({ visibleSeconds }) => visibleSeconds ?? 0));
            intervalVisits.hidden = !visits.length;
            status.hidden = Boolean(visits.length);
            status.textContent = visits.length ? "" : "No visits in this interval.";
            pagination.hidden = lastPage === 1;
            $("page-label").textContent = `Page ${page} of ${lastPage}`;
            newer.disabled = page <= 1;
            older.disabled = page >= lastPage;
            if (visits.length) {
                renderWindowLabel();
                $("count").textContent = countFormat.format(data.total) + (data.total === 1 ? " visit" : " visits");
                renderRows();
                showVisit(selected);
                const table = rows.closest(".visitor-history-table-wrap");
                table.scrollTop = 0;
                table.scrollTop = Math.max(0, rows.children[selected].getBoundingClientRect().bottom - table.getBoundingClientRect().bottom);
            }
        } catch (error) {
            showLoadError(current, error, "load visit history");
        } finally {
            finishLoad(current);
        }
    }

    function position() {
        if (!active.row) return;
        const { row, trigger } = active;
        const rowBottom = row.getBoundingClientRect().bottom;
        const frameTop = root.getBoundingClientRect().top + root.clientTop;
        const opener = trigger.getBoundingClientRect();
        const popupBox = popup.getBoundingClientRect();
        popup.style.setProperty("--visitor-history-top", rowBottom - frameTop + "px");
        const center = opener.left + opener.width / 2 - popupBox.left;
        popup.style.setProperty("--visitor-history-anchor", Math.max(15, Math.min(popupBox.width - 23, center - 5)) + "px");
    }

    function resetVisit(ip = "") {
        visits = [];
        entries = [];
        buckets = [];
        bucketIndex = null;
        markBucket = undefined;
        $("ip").textContent = ip;
        content.hidden = pagination.hidden = intervalVisits.hidden = detail.hidden = true;
    }

    function selectLocationIp(entry) {
        if (!entry || active.ip === entry.ip) return;
        active.ip = entry.ip;
        resetVisit(entry.ip);
        active.location.onSelect(entry);
        void load(1);
    }

    async function loadLocation(nextPage) {
        const { location } = active;
        active.ip = null;
        resetVisit();
        location.onSelect(null);
        const current = startLoad("Loading IPs for this location…", () => loadLocation(nextPage));
        location.request = current;
        locationPicker.inert = true;
        const query = new URLSearchParams(location.filters);
        query.set("page", String(nextPage));
        try {
            const data = await request("/visitors/map-ips?" + query, { signal: current.signal });
            if (current.signal.aborted) return;
            const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
            if (nextPage > lastPage) return void loadLocation(lastPage);
            location.entries = data.rows;
            location.page = nextPage;
            locationIp.replaceChildren(...data.rows.map(({ ip }) => new Option(ip, ip)));
            locationPicker.hidden = data.total <= 1;
            locationPages.hidden = lastPage === 1;
            locationPrevious.disabled = nextPage === 1;
            locationNext.disabled = nextPage === lastPage;
            $("location-page").textContent = `${nextPage} / ${lastPage}`;
            if (data.rows.length) {
                selectLocationIp(data.rows[0]);
            } else {
                status.textContent = "No IPs match this location and the current filters.";
            }
        } catch (error) {
            showLoadError(current, error, "load IPs for this location");
        } finally {
            if (active?.location === location && location.request === current) locationPicker.inert = false;
            finishLoad(current);
        }
    }

    function open(selection) {
        close();
        active = selection;
        const { row, trigger, ip, pinned, location } = selection;
        resetVisit(ip);
        locationPicker.hidden = true;
        popup.classList.toggle("is-map-history", Boolean(location));
        popup.hidden = false;
        row?.classList.add("is-history-open");
        trigger.setAttribute(location ? "aria-pressed" : "aria-expanded", "true");
        if (location) popup.scrollIntoView({ block: "nearest" });
        else position();
        if (pinned) popup.focus({ preventScroll: true });
        if (location) void loadLocation(1);
        else void load(1);
    }

    function scheduleClose() {
        clearTimeout(closeTimer);
        if (!active?.pinned) closeTimer = setTimeout(() => close(), 165);
    }

    popup.addEventListener("pointerenter", () => {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
    });
    popup.addEventListener("pointerleave", scheduleClose);
    popup.addEventListener("click", (event) => {
        if (!event.target.closest("button, a, select, label, [role='button'], #visitor-history-rows tr") &&
            !window.getSelection()?.toString()) selectBucket(null);
    });
    popup.addEventListener("focusin", () => {
        clearTimeout(closeTimer);
        if (active) active.pinned = true;
    });
    document.addEventListener("pointerdown", (event) => {
        if (active && !popup.contains(event.target) && !active.row?.contains(event.target) &&
            !active.trigger.contains(event.target)) close();
    });
    document.addEventListener("keydown", (event) => {
        if (!active || event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        close(popup.contains(document.activeElement));
    });
    $("close").addEventListener("click", () => close(true));
    retry.addEventListener("click", () => void retryLoad());
    newer.addEventListener("click", () => void load(page - 1));
    older.addEventListener("click", () => void load(page + 1));
    locationIp.addEventListener("change", () => {
        selectLocationIp(active?.location?.entries.find(({ ip }) => ip === locationIp.value));
    });
    locationPrevious.addEventListener("click", () => void loadLocation(active.location.page - 1));
    locationNext.addEventListener("click", () => void loadLocation(active.location.page + 1));
    const observer = new ResizeObserver(() => {
        if (!active) return;
        position();
        if (plot.clientWidth !== chartWidth) renderChart();
    });
    observer.observe(root);
    observer.observe(plot);
    $("zone").textContent = timeZone;

    return {
        close,
        openLocation(trigger, filters, onSelect, onClose) {
            open({ trigger, range: filters.get("range"), pinned: true, location: { filters, onSelect, onClose } });
        },
        setTimeZone(zone) {
            timeZone = zone;
            $("zone").textContent = zone;
            if (!popup.hidden && buckets.length) {
                renderChart();
                if (bucketIndex !== null && !intervalVisits.hidden && visits.length) {
                    renderWindowLabel();
                    renderRows();
                    showVisit(selected);
                }
            }
        },
        bindRow(row, trigger, ip, range) {
            trigger.addEventListener("click", () => {
                if (active?.row !== row) open({ row, trigger, ip, range, pinned: true });
                else if (active.pinned) close();
                else {
                    active.pinned = true;
                    clearTimeout(closeTimer);
                    popup.focus({ preventScroll: true });
                }
            });
            row.addEventListener("pointerenter", (event) => {
                if (event.pointerType === "touch" || active?.pinned) return;
                clearTimeout(openTimer);
                clearTimeout(closeTimer);
                if (active?.row !== row) openTimer = setTimeout(() => {
                    if (!row.querySelector(".visitor-row-actions:hover")) open({ row, trigger, ip, range, pinned: false });
                }, 160);
            });
            row.addEventListener("pointerleave", () => {
                clearTimeout(openTimer);
                if (active?.row === row) scheduleClose();
            });
        },
    };
}
