import "./analytics-admin.css";
import { initVisitorAnalytics } from "./analytics-visitors.js";

const api = "/ws/analytics/admin";
const setupMessage = "Set ANALYTICS_ADMIN_PASSWORD in the server’s .env file and restart the server to enable sign-in.";
const $ = (id) => document.getElementById(id);
const sessionView = $("session-view");
const loginView = $("login-view");
const dashboardView = $("dashboard-view");
const passwordInput = $("admin-password");
const loginButton = $("login-submit");
const logoutButton = $("sign-out");
const sessionRetry = $("session-retry");
const statsRetry = $("stats-retry");
const status = $("dashboard-status");
const report = $("report");
const summaryPeriod = $("summary-period");
const summarySelect = $("analytics-summary-period");
const plot = $("chart-plot");
const table = $("chart-data");
const rankingMore = $("ranking-more");
const rankingExtra = $("ranking-extra");
const rankingLimit = rankingExtra.start - 1;
const zoneSelect = $("analytics-time-zone");
const systemTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const zonePreference = "career-analytics-time-zone";
const timeZones = new Set(["UTC", systemTimeZone, ...(Intl.supportedValuesOf?.("timeZone") ?? [])]);
zoneSelect.options[0].textContent = "System (" + systemTimeZone + ")";
for (const zone of timeZones) zoneSelect.add(new Option(zone.replaceAll("_", " "), zone));
try {
    const saved = localStorage.getItem(zonePreference);
    if (timeZones.has(saved)) zoneSelect.value = saved;
} catch {
    // The selector still works when browser storage is unavailable.
}
const selectedTimeZone = () => zoneSelect.value === "system" ? systemTimeZone : zoneSelect.value;
const visitorAnalytics = initVisitorAnalytics({
    request,
    messageFor,
    onStatsChanged: loadStats,
    timeZone: selectedTimeZone(),
    onSessionExpired: () => showLogin("Your session expired. Sign in again.", true),
});
const number = new Intl.NumberFormat("en");
const contactSubmissions = initContactSubmissions();
const projectSourceLabels = new Map([
    ["direct", "Direct"],
    ["resume", "Résumé"],
    ["unknown", "Unknown"],
]);
const axisNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const hourFormat = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const reportDateFields = { year: "numeric", month: "short", day: "numeric" };
const axisFormats = {
    minute: hourFormat,
    hour: { month: "short", day: "numeric", ...hourFormat },
    day: { month: "short", day: "numeric" },
    week: { month: "short", day: "numeric" },
    month: { month: "short", year: "2-digit" },
};
const axisIntervals = { minute: "5-minute interval", hour: "Hour", day: "Day", week: "Week starting", month: "Month" };
const axisLabelWidths = { minute: 48, hour: 102, day: 62, week: 70, month: 70 };
const currentSummaryLabels = { hour: "This hour · ", day: "Today · ", week: "This week · ", month: "This month · " };
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function timestampFormatter(timeZone) {
    return new Intl.DateTimeFormat("en", { timeZone, ...reportDateFields, ...hourFormat, timeZoneName: "shortOffset" });
}

let statsRequest;
let displayedSeries = [];
let summaryContext;
let chartContext;

function request(endpoint, { data, signal } = {}) {
    return fetch(api + endpoint, {
        method: data === undefined ? "GET" : "POST",
        headers: data === undefined ? undefined : { "Content-Type": "application/json" },
        body: data === undefined ? undefined : JSON.stringify(data),
        credentials: "same-origin",
        cache: "no-store",
        signal,
    }).then(async (response) => {
        if (!response.ok) {
            const error = new Error("Analytics request failed");
            error.status = response.status;
            error.retryAfter = Number(response.headers.get("Retry-After"));
            if (response.status === 503) error.code = (await response.json().catch(() => null))?.code;
            throw error;
        }
        return response.status === 204 ? null : response.json();
    });
}

function messageFor(error, action) {
    if (error.code === "ANALYTICS_PASSWORD_UNSET") return setupMessage;
    if (error.status === 429) {
        if (error.retryAfter > 0) {
            return "Too many attempts. Try again in " + Math.ceil(error.retryAfter) + " seconds.";
        }
        return "Too many attempts. Wait a moment and try again.";
    }
    if (error.status === 503) return "Analytics is unavailable right now.";
    if (error.status === 401 && action === "sign in") return "That password was not accepted.";
    return "Could not " + action + ". Try again.";
}

function initContactSubmissions() {
    const rows = $("contacts-rows");
    const wrap = $("contacts-table-wrap");
    const status = $("contacts-status");
    const refresh = $("contacts-refresh");
    const pagination = $("contacts-pagination");
    const pageLabel = $("contacts-page-label");
    const previous = $("contacts-previous");
    const next = $("contacts-next");
    const dialog = $("contact-delete-dialog");
    const description = $("contact-delete-description");
    let page = 1;
    let hasMore = false;
    let pendingDeletion;
    let controller;

    function setTimeZone() {
        const timeZone = selectedTimeZone();
        const formatter = new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium", timeStyle: "medium" });
        $("contacts-submitted").textContent = "Submitted (" + timeZone + ")";
        for (const time of rows.querySelectorAll("time")) {
            time.textContent = formatter.format(new Date(time.dateTime));
        }
    }

    function render({ contacts, total, page: current, pageSize }) {
        page = current;
        const offset = (page - 1) * pageSize;
        const end = offset + contacts.length;
        hasMore = end < total;
        wrap.hidden = !contacts.length;
        pagination.hidden = total <= pageSize;
        pageLabel.textContent = total
            ? number.format(offset + 1) + "–" + number.format(end) + " of " + number.format(total) : "";
        rows.replaceChildren();
        contacts.forEach(({ id, ip, contact, submittedAt }, index) => {
            const row = rows.insertRow();
            const ordinal = number.format(offset + index + 1);
            row.insertCell().textContent = ordinal;
            const address = document.createElement("code");
            address.textContent = ip || "—";
            row.insertCell().append(address);
            row.insertCell().textContent = contact;
            const time = document.createElement("time");
            time.dateTime = submittedAt;
            row.insertCell().append(time);
            const button = document.createElement("button");
            button.type = "button";
            button.className = "quiet-button visitor-action block-action";
            button.textContent = "Delete";
            button.setAttribute("aria-label", "Delete submission " + ordinal);
            button.addEventListener("click", () => {
                pendingDeletion = id;
                description.textContent = contact + " · " + time.textContent;
                dialog.returnValue = "cancel";
                dialog.showModal();
            });
            row.insertCell().append(button);
        });
        setTimeZone();
    }

    function setBusy(busy) {
        wrap.setAttribute("aria-busy", String(busy));
        refresh.disabled = busy;
        previous.disabled = busy || page === 1;
        next.disabled = busy || !hasMore;
        for (const button of rows.querySelectorAll("button")) button.disabled = busy;
    }

    async function load(targetPage = 1, deleteId) {
        controller?.abort();
        controller = new AbortController();
        const { signal } = controller;
        const trigger = document.activeElement;
        setBusy(true);
        let notice = "";
        status.textContent = deleteId ? "Deleting submission…" : "Loading submissions…";
        try {
            if (deleteId) {
                try {
                    await request("/contacts/delete", { data: { id: deleteId }, signal });
                    notice = "Submission deleted. ";
                } catch (error) {
                    if (error.status !== 404) throw error;
                    notice = "Submission already deleted. ";
                }
                if (signal.aborted) return;
            }
            const result = await request("/contacts?page=" + targetPage, { signal });
            if (signal.aborted) return;
            render(result);
            status.textContent = notice + (result.contacts.length ? "" : "No contact submissions yet.");
        } catch (error) {
            if (signal.aborted) return;
            if (error.status === 401) return showLogin("Your session expired. Sign in again.", true);
            if (notice) {
                rows.replaceChildren();
                wrap.hidden = pagination.hidden = true;
            }
            status.textContent = notice + messageFor(error, deleteId && !notice ? "delete submission" : "load submissions");
        } finally {
            if (!signal.aborted) {
                setBusy(false);
                if (document.activeElement === document.body) {
                    if (deleteId) (wrap.hidden ? refresh : wrap).focus({ preventScroll: true });
                    else if (trigger === refresh || pagination.contains(trigger)) {
                        (trigger.disabled || pagination.hidden ? refresh : trigger).focus({ preventScroll: true });
                    }
                }
            }
        }
    }

    refresh.addEventListener("click", () => load());
    previous.addEventListener("click", () => load(page - 1));
    next.addEventListener("click", () => load(page + 1));
    dialog.addEventListener("close", () => {
        const id = pendingDeletion;
        pendingDeletion = undefined;
        description.textContent = "";
        if (id && dialog.returnValue === "delete") load(page, id);
    });

    function clear() {
        controller?.abort();
        pendingDeletion = undefined;
        if (dialog.open) dialog.close("cancel");
        description.textContent = status.textContent = pageLabel.textContent = "";
        rows.replaceChildren();
        wrap.hidden = pagination.hidden = true;
        page = 1;
        hasMore = false;
        setBusy(false);
    }

    return { load, clear, setTimeZone };
}

function hideReport() {
    statsRequest?.abort();
    visitorAnalytics.clear();
    contactSubmissions.clear();
    displayedSeries = [];
    summaryContext = undefined;
    chartContext = undefined;
    plot.replaceChildren();
    $("chart-rows").replaceChildren();
    renderRanking([]);
    $("chart-range").textContent = "";
    summaryPeriod.hidden = true;
    summaryPeriod.textContent = "";
    summarySelect.disabled = true;
    summarySelect.value = "0";
    table.open = false;
    table.hidden = true;
    $("visit-count").textContent = "—";
    $("project-count").textContent = "—";
    report.setAttribute("aria-busy", "false");
}

function showLogin(message = "", moveFocus = false) {
    hideReport();
    sessionView.hidden = true;
    dashboardView.hidden = true;
    logoutButton.hidden = true;
    loginView.hidden = false;
    $("login-status").textContent = message;
    if (moveFocus) passwordInput.focus();
}

function showDashboard(moveFocus = false) {
    sessionView.hidden = true;
    loginView.hidden = true;
    dashboardView.hidden = false;
    logoutButton.hidden = false;
    if (moveFocus) $("dashboard-heading").focus();
    loadStats();
    visitorAnalytics.load();
    contactSubmissions.load();
}

async function checkSession() {
    sessionRetry.hidden = true;
    $("session-status").textContent = "Checking your session…";
    try {
        const result = await request("/session");
        if (result.configured === false) {
            $("session-status").textContent = setupMessage;
            sessionRetry.hidden = false;
        } else if (result.authenticated) showDashboard();
        else showLogin();
    } catch (error) {
        $("session-status").textContent = messageFor(error, "check your session");
        sessionRetry.hidden = false;
    }
}

function svgElement(name, attributes = {}) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
}

function linePath(points) {
    let path = "M " + points[0].x + " " + points[0].y;
    for (let index = 1; index < points.length; index++) {
        const before = points[index - 1];
        const after = points[index];
        const middle = (before.x + after.x) / 2;
        path += " C " + middle + " " + before.y + ", " + middle + " " + after.y + ", " + after.x + " " + after.y;
    }
    return path;
}

function renderChart() {
    if (report.getAttribute("aria-busy") === "true") return;
    if (!chartContext) {
        const empty = document.createElement("p");
        empty.className = "chart-empty";
        empty.textContent = "No activity in this period.";
        plot.replaceChildren(empty);
        return;
    }

    const { start, end, unit, series, ticks, axisDate, startLabel, timedStart } = chartContext;
    const width = Math.max(270, plot.clientWidth);
    const height = 232;
    const top = 12;
    const baseline = height - 29;
    const left = 43;
    const right = width - 27;
    const maximum = series.reduce((max, row) => Math.max(max, row.visits, row.projectViews), 0);
    const step = Math.max(1, Math.ceil(maximum / 4));
    const svg = svgElement("svg", { viewBox: "0 0 " + width + " " + height, height });
    const x = (date) => left + (right - left) * (date - start) / (end - start);
    const y = (value) => baseline - (baseline - top) * value / (step * 4);

    for (let row = 0; row <= 4; row++) {
        const value = row * step;
        const yy = y(value);
        svg.append(svgElement("line", { x1: left, x2: right, y1: yy, y2: yy, class: "chart-grid" }));
        const label = svgElement("text", { x: left - 8, y: yy + 4, "text-anchor": "end", class: "chart-label" });
        label.textContent = axisNumber.format(value);
        svg.append(label);
    }

    function addTick(text, position, anchor) {
        const label = svgElement("text", {
            x: position, y: baseline + 21, "text-anchor": anchor,
            class: "chart-label chart-time-label",
        });
        label.textContent = text;
        svg.append(label);
    }
    addTick(startLabel, left, "start");
    const labelWidth = axisLabelWidths[unit];
    let lastTick = left + (timedStart ? axisLabelWidths.hour - labelWidth : 0);
    for (const date of ticks) {
        const position = x(date);
        if (position - lastTick < labelWidth || right - position < labelWidth) continue;
        addTick(axisDate.format(date), position, "middle");
        lastTick = position;
    }
    const endLabel = unit === "minute" || unit === "hour" ? end : new Date(end.getTime() - 1);
    addTick(axisDate.format(endLabel), right, "end");

    for (const [key, className] of [["visits", "visits"], ["projectViews", "project-views"]]) {
        const points = series.map((row) => ({ x: x(row.date), y: y(row[key]) }));
        if (!points.length) continue;
        if (points.length === 1) {
            svg.append(svgElement("circle", {
                cx: points[0].x, cy: points[0].y, r: 4, class: "chart-point " + className,
            }));
            continue;
        }
        const path = linePath(points);
        if (key === "visits") {
            svg.append(svgElement("path", {
                d: path + " L " + points.at(-1).x + " " + baseline + " H " + points[0].x + " Z", class: "chart-area",
            }));
        }
        svg.append(svgElement("path", { d: path, class: "chart-line " + className }));
    }
    plot.replaceChildren(svg);
}

function renderChartPanel(chart, timeZone, allTime) {
    const start = chart?.start ? new Date(chart.start) : null;
    const end = chart?.end ? new Date(chart.end) : null;
    chartContext = undefined;
    if (!start || !(end > start)) {
        $("chart-range").textContent = "Time shown in " + timeZone + ".";
        $("chart-rows").replaceChildren();
        table.hidden = true;
        return;
    }

    const { unit } = chart;
    const series = chart.series.map((row) => ({ ...row, date: new Date(row.bucket) }));
    const ticks = chart.ticks?.map((value) => new Date(value)) ?? series.map(({ date }) => date);
    const axisDate = new Intl.DateTimeFormat("en", { timeZone, ...axisFormats[unit] });
    const hasTimedBuckets = unit === "minute" || unit === "hour";
    const timestamp = timestampFormatter(timeZone);
    const rangeDate = hasTimedBuckets ? timestamp : new Intl.DateTimeFormat("en", { timeZone, ...reportDateFields });
    const showStartTime = allTime || chart.partialStart;
    const timedStart = showStartTime && !hasTimedBuckets;
    const startLabel = timedStart
        ? new Intl.DateTimeFormat("en", { timeZone, ...axisFormats.hour }).format(start)
        : axisDate.format(start);
    chartContext = { start, end, unit, series, ticks, axisDate, startLabel, timedStart };
    const rangeEnd = hasTimedBuckets ? end : new Date(end.getTime() - 1);
    const rangeLabel = timedStart ? timestamp.format(start) + " – " + rangeDate.format(rangeEnd)
        : rangeDate.formatRange(start, rangeEnd);
    $("chart-range").textContent = rangeLabel + " · " + timeZone;
    $("chart-interval").textContent = axisIntervals[unit] + " (" + timeZone + ")";
    $("chart-rows").replaceChildren(...series.map(({ date, visits, projectViews }) => {
        const row = document.createElement("tr");
        const dateLabel = showStartTime && date.getTime() === start.getTime() ? timestamp.format(date) : rangeDate.format(date);
        for (const text of [dateLabel, number.format(visits), number.format(projectViews)]) {
            row.insertCell().textContent = text;
        }
        return row;
    }));
    table.hidden = series.length === 0;
}

function renderRanking(projects) {
    const items = [];
    const max = Math.max(1, ...projects.map((project) => project.views));
    projects.forEach((project, index) => {
        const item = document.createElement("li");
        const rank = document.createElement("span");
        rank.className = "rank-number";
        rank.setAttribute("aria-hidden", "true");
        rank.textContent = index + 1;
        const info = document.createElement("span");
        const projectName = document.createElement("span");
        projectName.className = "rank-label";
        projectName.textContent = project.name;
        const year = document.createElement("span");
        year.className = "rank-year";
        year.textContent = project.year;
        info.append(projectName, year);
        if (project.sources?.length) {
            const sources = document.createElement("span");
            sources.className = "rank-sources";
            const label = document.createElement("span");
            label.className = "sr-only";
            label.textContent = "Sources ";
            sources.append(label, project.sources.map(({ source, views }) =>
                (projectSourceLabels.get(source) ?? source ?? "Unknown") + " " + number.format(views)
            ).join(" · "));
            info.append(sources);
        }
        const count = document.createElement("span");
        count.className = "rank-views";
        count.textContent = number.format(project.views);
        const unit = document.createElement("span");
        unit.className = "sr-only";
        unit.textContent = " views";
        count.append(unit);
        const bar = document.createElement("progress");
        bar.className = "rank-bar";
        bar.max = max;
        bar.value = project.views;
        bar.setAttribute("aria-hidden", "true");
        item.append(rank, info, count, bar);
        items.push(item);
    });
    $("ranking").replaceChildren(...items.slice(0, rankingLimit));
    const moreItems = items.slice(rankingLimit);
    rankingExtra.replaceChildren(...moreItems);
    rankingMore.hidden = moreItems.length === 0;
    if (rankingMore.hidden) rankingMore.open = false;
    else {
        const count = moreItems.length;
        rankingMore.querySelector("summary").textContent =
            "Show " + number.format(count) + (count === 1 ? " more project" : " more projects");
    }
    $("ranking-empty").hidden = items.length > 0;
}

function summaryDateLabel(index) {
    const { period, formatter, nextBucket } = summaryContext;
    const start = displayedSeries[index].date;
    const end = displayedSeries[index + 1]?.date ?? nextBucket;
    if (end && period === "hour") return formatter.formatRange(start, end);
    if (end && period === "week") return formatter.formatRange(start, new Date(end.getTime() - 1));
    return period === "week" ? "Week of " + formatter.format(start) : formatter.format(start);
}

function updateSummaryOptions() {
    summarySelect.disabled = !displayedSeries.length;
    if (summarySelect.disabled) return;
    const selection = summarySelect.value || "0";
    const periods = displayedSeries.map((_, index) => {
        const offset = displayedSeries.length - 1 - index;
        const label = summaryDateLabel(index) + (offset === 0 ? " (current)" : "");
        return new Option(label, String(offset));
    }).reverse();
    summarySelect.replaceChildren(new Option("All", "all"), ...periods);
    summarySelect.value = selection === "all" || Number(selection) < displayedSeries.length ? selection : "0";
}

function currentPeriodProgress(period, start, asOf, timeZone) {
    if (period === "month") {
        const day = new Intl.DateTimeFormat("en", { timeZone, day: "numeric" }).format(asOf);
        return "Day " + day;
    }

    let unit = "minute";
    let elapsed = Math.floor((asOf - start) / 60_000);
    if (period === "day") {
        unit = "hour";
        elapsed = Math.floor(elapsed / 60);
    } else if (period === "week") {
        unit = "day";
        const weekday = new Intl.DateTimeFormat("en", { timeZone, weekday: "short" }).format(asOf);
        elapsed = weekdays.indexOf(weekday);
    }
    return new Intl.NumberFormat("en", { style: "unit", unit, unitDisplay: "long" }).format(elapsed) + " elapsed";
}

function renderSummary() {
    if (summarySelect.value === "all" && summaryContext && displayedSeries.length) {
        const { allTime, timeZone } = summaryContext;
        $("visit-count").textContent = allTime ? number.format(allTime.visits) : "—";
        $("project-count").textContent = allTime ? number.format(allTime.projectViews) : "—";
        summaryPeriod.hidden = false;
        summaryPeriod.textContent = allTime?.start
            ? "All time · Since " + timestampFormatter(timeZone).format(new Date(allTime.start))
            : "All time";
        return;
    }
    const offset = Number(summarySelect.value);
    const index = displayedSeries.length - 1 - offset;
    const entry = displayedSeries[index];
    $("visit-count").textContent = number.format(entry?.visits ?? 0);
    $("project-count").textContent = number.format(entry?.projectViews ?? 0);
    summaryPeriod.hidden = !entry;
    if (!entry) {
        summaryPeriod.textContent = "";
        return;
    }

    const { period, timeZone, asOf } = summaryContext;
    const label = offset === 0 ? currentSummaryLabels[period] : "";
    summaryPeriod.textContent = label + summaryDateLabel(index);
    if (offset === 0 && asOf >= entry.date.getTime()) {
        summaryPeriod.textContent += " · " + currentPeriodProgress(period, entry.date, asOf, timeZone);
    }
}

function renderReport(data, period, timeZone) {
    displayedSeries = data.series.map((row) => ({ ...row, date: new Date(row.bucket) }))
        .filter((row) => Number.isFinite(row.date.getTime()));
    const formatter = period === "hour" ? timestampFormatter(timeZone)
        : new Intl.DateTimeFormat("en", { timeZone, dateStyle: "medium" });
    const summaryFormatter = period === "month"
        ? new Intl.DateTimeFormat("en", { timeZone, month: "long", year: "numeric" })
        : formatter;
    const asOf = data.asOf ? Date.parse(data.asOf) : Date.now();
    const nextBucket = data.nextBucket ? new Date(data.nextBucket) : null;
    summaryContext = { period, timeZone, formatter: summaryFormatter, asOf, nextBucket, allTime: data.allTime };
    updateSummaryOptions();
    renderSummary();
    renderChartPanel(data.chart, timeZone, Boolean(data.allTime));
    renderRanking(data.projects);
}

async function loadStats() {
    statsRequest?.abort();
    const controller = new AbortController();
    statsRequest = controller;
    const period = document.querySelector("input[name=period]:checked").value;
    const timeZone = selectedTimeZone();
    report.setAttribute("aria-busy", "true");
    plot.replaceChildren();
    table.hidden = true;
    $("chart-range").textContent = "";
    status.textContent = "Loading activity…";
    statsRetry.hidden = true;

    try {
        const query = new URLSearchParams({ period, timeZone, summary: summarySelect.value || "0" });
        const data = await request("/stats?" + query, { signal: controller.signal });
        if (controller.signal.aborted) return;
        renderReport(data, period, timeZone);
        status.textContent = "";
    } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) {
            showLogin("Your session expired. Sign in again.", true);
            return;
        }
        renderReport({ series: [], projects: [] }, period, timeZone);
        $("visit-count").textContent = "—";
        $("project-count").textContent = "—";
        plot.replaceChildren();
        $("ranking-empty").hidden = true;
        status.textContent = messageFor(error, "load activity");
        statsRetry.hidden = false;
    } finally {
        if (statsRequest === controller) {
            report.setAttribute("aria-busy", "false");
            if (!controller.signal.aborted && statsRetry.hidden) renderChart();
        }
    }
}

$("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loginButton.disabled) return;
    const password = passwordInput.value;
    passwordInput.value = "";
    loginButton.disabled = true;
    $("login-status").textContent = "";

    try {
        await request("/login", { data: { password } });
        showDashboard(true);
    } catch (error) {
        $("login-status").textContent = messageFor(error, "sign in");
        passwordInput.focus();
    } finally {
        loginButton.disabled = false;
    }
});

logoutButton.addEventListener("click", async () => {
    logoutButton.disabled = true;
    try {
        await request("/logout", { data: {} });
        showLogin("", true);
    } catch (error) {
        if (error.status === 401) showLogin("", true);
        else status.textContent = messageFor(error, "sign out");
    } finally {
        logoutButton.disabled = false;
    }
});

sessionRetry.addEventListener("click", checkSession);
statsRetry.addEventListener("click", loadStats);
summarySelect.addEventListener("change", () => {
    renderSummary();
    loadStats();
});
document.querySelector(".period-select").addEventListener("change", loadStats);
zoneSelect.addEventListener("change", () => {
    try { localStorage.setItem(zonePreference, zoneSelect.value); } catch { /* The selection works for this page. */ }
    visitorAnalytics.setTimeZone(selectedTimeZone());
    contactSubmissions.setTimeZone();
    loadStats();
});
new ResizeObserver(() => {
    if (!dashboardView.hidden) renderChart();
}).observe(plot);
checkSession();
