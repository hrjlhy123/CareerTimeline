import { getTimelineRange, isTimelineYear, yearForOrdinal } from "./timeline-years.js";
import { getProjectThumbnail } from "./project-thumbnails.js";
import { sanitizeProjectUrls } from "./project-preview.js";

export function createMobileYearDigits() {
    const digits = document.createElement("span");
    digits.className = "mobile-year-digits";
    digits.setAttribute("aria-hidden", "true");
    digits.append(document.createElement("span"), document.createElement("span"));
    return digits;
}

export function setMobileYearDigits(element, year) {
    const digits = String(year).padStart(4, "0");
    element.firstElementChild.textContent = digits.slice(0, 2);
    element.lastElementChild.textContent = digits.slice(2);
}

export function createMobileGallery({ getTimeline, travel, displayName, onSelectYear, onOpenProject, onCloseProject }) {
    const belt = document.querySelector("div.timelineBelt");
    const fallback = belt.querySelector(".mobile-year-fallback");
    const allYearsButton = document.querySelector(".mobile-all-years");
    const heading = document.querySelector(".mobile-project-heading");
    const groups = document.querySelector(".mobile-project-groups");
    const status = document.querySelector(".mobile-project-status");
    const dialog = document.querySelector(".mobile-project-dialog");
    const title = dialog.querySelector("#mobile-preview-title");
    const frame = dialog.querySelector(".mobile-preview-frame");
    const emptyPreview = dialog.querySelector(".mobile-preview-empty");
    const external = dialog.querySelector(".mobile-preview-external");
    const closeButton = dialog.querySelector(".mobile-preview-close");
    const { startYear, endYear, count } = getTimelineRange();
    const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
    const initialCenter = Math.max(startYear, endYear - 1);
    const yearAt = (year, offset) => yearForOrdinal(year - startYear + offset);

    let active = false;
    let year = endYear;
    let showAllYears = false;
    let fallbackCenter = initialCenter;
    let projectsByYear = null;
    let gesture = null;
    let suppressClickUntil = 0;
    let alignment = null;
    let opener = null;

    const fallbackPlates = Array.from({ length: Math.min(count, 3) }, () => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        const digits = createMobileYearDigits();
        button.type = "button";
        button.className = "mobile-year-button";
        button.append(digits);
        button.addEventListener("click", (event) => selectYear(button.dataset.year, {
            focusSelected: event.detail === 0 || fallback.contains(document.activeElement),
        }));
        item.append(button);
        fallback.append(item);
        return { button, digits };
    });

    function renderYears(focusSelected = false) {
        allYearsButton.setAttribute("aria-pressed", String(showAllYears));
        const years = count < 3
            ? Array.from({ length: count }, (_, index) => startYear + index)
            : [-1, 0, 1].map((offset) => yearAt(fallbackCenter, offset));
        years.forEach((visibleYear, index) => {
            const { button, digits } = fallbackPlates[index];
            setMobileYearDigits(digits, visibleYear);
            button.dataset.year = visibleYear;
            button.setAttribute("aria-label", `Show projects from ${visibleYear}`);
            button.setAttribute("aria-pressed", String(!showAllYears && visibleYear === year));
        });
        if (focusSelected) fallback.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }

    function createProjectRow(project) {
        const name = displayName(project.name);
        const item = document.createElement("li");
        item.dataset.year = project.year;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mobile-project-button";
        button.setAttribute("aria-label", `Open project: ${name}`);
        button.setAttribute("aria-haspopup", "dialog");

        const thumbnail = document.createElement("span");
        thumbnail.className = "mobile-project-image";
        thumbnail.setAttribute("aria-hidden", "true");
        const initials = name.split(/\s+/).slice(0, 2).map((word) => word[0]).join("");
        const thumbnailUrl = getProjectThumbnail(project);
        if (thumbnailUrl) {
            const image = document.createElement("img");
            image.alt = "";
            image.loading = "lazy";
            image.decoding = "async";
            image.addEventListener("error", () => { thumbnail.textContent = initials; }, { once: true });
            image.src = thumbnailUrl;
            thumbnail.append(image);
        } else {
            thumbnail.textContent = initials;
        }

        const label = document.createElement("span");
        label.className = "mobile-project-name";
        label.textContent = name;
        const chevron = document.createElement("span");
        chevron.className = "mobile-project-chevron";
        chevron.setAttribute("aria-hidden", "true");
        button.append(thumbnail, label, chevron);
        button.addEventListener("click", () => openProject(project, button));
        item.append(button);
        return item;
    }

    function createProjectList(entries) {
        const list = document.createElement("ul");
        list.className = "mobile-project-list";
        list.append(...entries.map(createProjectRow));
        return list;
    }

    function renderProjects() {
        heading.textContent = showAllYears ? "All projects" : `${year} Projects`;
        if (!projectsByYear) return;

        if (showAllYears) {
            const years = [...projectsByYear.keys()].sort((a, b) => b - a);
            groups.replaceChildren(...years.map((projectYear) => {
                const group = document.createElement("div");
                group.className = "mobile-project-group";
                const yearHeading = document.createElement("h3");
                yearHeading.className = "mobile-project-year";
                yearHeading.textContent = projectYear;
                group.append(yearHeading, createProjectList(projectsByYear.get(projectYear)));
                return group;
            }));
            status.textContent = years.length ? "" : "No projects available.";
        } else {
            const entries = projectsByYear.get(year) ?? [];
            groups.replaceChildren(createProjectList(entries));
            status.textContent = entries.length ? "" : `No projects for ${year}.`;
        }
    }

    allYearsButton.addEventListener("click", () => {
        if (!active) return;
        showAllYears = !showAllYears;
        onSelectYear(showAllYears ? null : year);
        renderYears();
        renderProjects();
    });

    function openProject(project, button = null) {
        if (!active || dialog.open) return;
        const name = displayName(project.name);
        const [url] = sanitizeProjectUrls(project.URLs);
        opener = button;
        title.textContent = name;
        frame.title = `${name} preview`;
        frame.hidden = !url;
        emptyPreview.hidden = Boolean(url);
        external.hidden = !url;
        if (url) {
            external.href = url;
            frame.src = url;
        } else {
            external.removeAttribute("href");
        }
        dialog.showModal();
        onOpenProject(project);
    }

    closeButton.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        if (dialog.open) return;
        frame.removeAttribute("src");
        onCloseProject();
        if (active) (opener?.isConnected ? opener : heading).focus({ preventScroll: true });
        opener = null;
    });

    function selectYear(nextYear, { center = true, focusSelected = false } = {}) {
        if (!isTimelineYear(nextYear)) return;
        const changed = showAllYears || year !== Number(nextYear);
        showAllYears = false;
        year = Number(nextYear);
        if (center) fallbackCenter = year;
        onSelectYear(year);
        if (changed) renderProjects();
        renderYears(focusSelected && !getTimeline().ready);
        if (center) alignYear(year, focusSelected);
    }

    function alignYear(centerYear, focusSelected = false) {
        alignment = { year: centerYear, focusSelected, lastVersion: -1, steps: 0 };
        syncTimeline(getTimeline());
    }

    function syncTimeline(data) {
        const modelReady = active && data.ready && data.horizontal;
        belt.classList.toggle("is-mobile-model-ready", modelReady);
        if (!modelReady || data.moving || !alignment || gesture?.dragging || alignment.lastVersion === data.version) return;

        // Phase increases as a plate travels left across the front of the model.
        const slots = data.timelineSlots;
        const anchor = slots.reduce((nearest, slot) =>
            Math.abs(slot.phase - 0.5) < Math.abs(nearest.phase - 0.5) ? slot : nearest,
        );
        let offset = alignment.year - yearForOrdinal(anchor.ordinal);
        if (offset > count / 2) offset -= count;
        if (offset < -count / 2) offset += count;
        const degrees = (0.5 - anchor.phase + offset / slots.length) * data.degreesPerLap;
        if (Math.abs(degrees) < 0.8 || alignment.steps >= 4) {
            if (alignment.focusSelected) {
                belt.querySelector('.timeList [aria-pressed="true"][tabindex="0"]')?.focus({ preventScroll: true });
            }
            alignment = null;
            return;
        }
        alignment.lastVersion = data.version;
        alignment.steps += 1;
        travel(degrees);
    }

    function finishGesture(event) {
        if (gesture?.id !== event.pointerId) return;
        const finished = gesture;
        gesture = null;
        if (!finished.dragging) {
            if (event.type === "pointerup" && finished.plate &&
                Math.hypot(event.clientX - finished.x, event.clientY - finished.y) < 8) {
                // A browser can suppress a compatibility click just after a swipe.
                suppressClickUntil = performance.now() + 350;
                selectYear(finished.plate.dataset.year);
            }
            return;
        }
        belt.style.removeProperty("--mobile-belt-drag");
        suppressClickUntil = performance.now() + 350;
        const distance = event.clientX - finished.x;
        const threshold = Math.max(20, belt.clientWidth * 0.075);
        if (event.type === "pointerup" && Math.abs(distance) >= threshold) {
            selectYear(yearAt(year, distance < 0 ? 1 : -1));
        } else if (finished.travel) {
            // Reverse any visual travel from a swipe that did not select a year.
            travel(-finished.travel);
        }
    }

    belt.addEventListener("pointerdown", (event) => {
        if (!active || !event.isPrimary || event.button !== 0 || count === 1) return;
        suppressClickUntil = 0;
        const plate = event.pointerType === "touch"
            ? event.target.closest(".mobile-year-button, .timeList > li[data-year]")
            : null;
        gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, plate, travel: 0, dragging: false };
    });
    belt.addEventListener("pointermove", (event) => {
        if (gesture?.id !== event.pointerId) return;
        const dx = event.clientX - gesture.x;
        const dy = event.clientY - gesture.y;
        if (!gesture.dragging) {
            if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) gesture = null;
            if (!gesture || Math.abs(dx) < 8) return;
            gesture.dragging = true;
            alignment = null;
            belt.setPointerCapture(event.pointerId);
        }

        if (motionPreference.matches) return;
        const data = getTimeline();
        if (data.ready && data.horizontal) {
            const step = data.degreesPerLap / data.timelineSlots.length;
            const nextTravel = -Math.max(-1, Math.min(1, 3 * dx / belt.clientWidth)) * step;
            travel(nextTravel - gesture.travel);
            gesture.travel = nextTravel;
        } else {
            belt.style.setProperty("--mobile-belt-drag", `${Math.max(-32, Math.min(32, dx * 0.32))}px`);
        }
    });
    belt.addEventListener("pointerup", finishGesture);
    belt.addEventListener("pointercancel", finishGesture);
    belt.addEventListener("lostpointercapture", (event) => {
        // A touch starts with implicit capture on the child it touched.
        if (event.target === belt) finishGesture(event);
    });
    belt.addEventListener("click", (event) => {
        if (active && event.detail && performance.now() < suppressClickUntil) {
            event.stopPropagation();
            event.preventDefault();
        }
    }, true);
    belt.addEventListener("keydown", (event) => {
        if (!active || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        selectYear(yearAt(year, event.key === "ArrowRight" ? 1 : -1), { focusSelected: true });
    });

    return {
        setActive(enabled) {
            if (enabled === active) return;
            active = enabled;
            if (active) {
                onSelectYear(showAllYears ? null : year);
                renderYears();
                renderProjects();
            } else {
                gesture = null;
                alignment = null;
                belt.style.removeProperty("--mobile-belt-drag");
                if (dialog.open) dialog.close();
            }
            syncTimeline(getTimeline());
        },
        setProjects(entries) {
            projectsByYear = new Map();
            for (const project of entries) {
                const projectYear = Number(project.year);
                if (!Number.isInteger(projectYear) || projectYear < 1 || projectYear > 9999) continue;
                if (!projectsByYear.has(projectYear)) projectsByYear.set(projectYear, []);
                projectsByYear.get(projectYear).push(project);
            }
            renderProjects();
        },
        selectYear,
        openProject,
        syncTimeline,
    };
}
