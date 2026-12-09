import { getMobileYearInk, getTimelineRange, isTimelineYear, yearForOrdinal } from "./timeline-years.js";
import { getCenteredTimelineSlot } from "./timeline-layout.js";
import { getProjectThumbnail, getProjectThumbnailGradient } from "./project-thumbnails.js";
import { formatProjectSubtitle, getMobilePreviewLayout, sanitizeProjectUrls } from "./project-preview.js";
import { tagGalleryProjectUrl } from "./project-source.js";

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
    const [shade, ink] = getMobileYearInk(year);
    element.style.setProperty("--mobile-year-ink-shade", shade);
    element.style.setProperty("--mobile-year-ink", ink);
}

function setThumbnailDrift(thumbnail, baseScale) {
    const startAngle = Math.random() * 2 * Math.PI;
    const duration = 14 + Math.random() * 8;
    const sizes = [1, 0.9 + Math.random() * 0.1, 0.9, 0.9 + Math.random() * 0.1];
    const firstSize = Math.floor(Math.random() * sizes.length);
    thumbnail.style.setProperty("--thumbnail-base-diameter", `calc(${baseScale} * var(--mobile-thumbnail-size))`);
    thumbnail.style.setProperty("--thumbnail-drift-duration", `${duration}s`);
    thumbnail.style.setProperty("--thumbnail-drift-delay", `${-Math.random() * duration}s`);

    for (let point = 0; point < 4; point++) {
        const angle = startAngle + point * Math.PI / 2 + (Math.random() - 0.5) * 0.7;
        const distance = 0.45 + Math.random() * 0.55;
        const x = (Math.cos(angle) * distance).toFixed(3);
        const y = (Math.sin(angle) * distance).toFixed(3);
        thumbnail.style.setProperty(`--thumbnail-drift-${point}`,
            `calc(50% + ${x} * var(--mobile-thumbnail-travel)) calc(50% + ${y} * var(--mobile-thumbnail-travel))`);
        const size = sizes[(firstSize + point) % sizes.length];
        thumbnail.style.setProperty(`--thumbnail-diameter-${point}`, `calc(${size} * var(--thumbnail-base-diameter))`);
    }
}

export function createMobileGallery({ getTimeline, travel, stopTravel, displayName, onSelectYear, onOpenProject, onCloseProject }) {
    const root = document.documentElement;
    const belt = document.querySelector("div.timelineBelt");
    const fallback = belt.querySelector(".mobile-year-fallback");
    const galleryTitle = document.querySelector(".mainFrame > .title > p.title");
    const header = galleryTitle.parentElement;
    const mainFrame = header.parentElement;
    const expandedTitle = galleryTitle.textContent;
    header.dataset.expandedTitle = expandedTitle;
    const allYearsButton = document.querySelector(".mobile-all-years");
    const heading = document.querySelector(".mobile-project-heading");
    const groups = document.querySelector(".mobile-project-groups");
    const projectSection = groups.parentElement;
    const status = document.querySelector(".mobile-project-status");
    const dialog = document.querySelector(".mobile-project-dialog");
    const title = dialog.querySelector("#mobile-preview-title");
    const frame = dialog.querySelector(".mobile-preview-frame");
    const emptyPreview = dialog.querySelector(".mobile-preview-empty");
    const external = dialog.querySelector(".mobile-preview-external");
    const closeButton = dialog.querySelector(".mobile-preview-close");
    const thumbnailScales = new Map();
    const thumbnailObserver = typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            for (const entry of entries) entry.target.classList.toggle("is-drifting", entry.isIntersecting);
        })
        : null;
    const { startYear, endYear, count } = getTimelineRange();
    const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
    const coarsePointer = matchMedia("(pointer: coarse)");
    const landscapeViewport = matchMedia("(orientation: landscape)");
    const screenOrientation = window.screen.orientation;
    const yearAt = (year, offset) => yearForOrdinal(year - startYear + offset);
    const yearDistance = (from, to) => {
        const distance = to - from;
        return Math.abs(distance) > count / 2 ? distance - Math.sign(distance) * count : distance;
    };

    let active = false;
    let year = endYear;
    let showAllYears = false;
    let projectsByYear = null;
    let gesture = null;
    let suppressClickUntil = 0;
    let alignment = null;
    let opener = null;
    let previewScrollTop = null;
    let portraitRotation = 0;
    let coast = null;
    let headerScrollAnchor = 0;
    let headerPull = null;
    let lastGalleryScrollTop = 0;
    let galleryScrollIdle;
    const headerScrollThreshold = 14;
    const projectScroller = () => portraitRotation ? groups : document.scrollingElement;

    function syncHeaderHeight() {
        if (!active) return;
        root.style.setProperty("--mobile-title-height", `${header.offsetHeight}px`);
    }
    const headerResizeObserver = new ResizeObserver(syncHeaderHeight);

    function scrollProjectsTo(top) {
        const scroller = projectScroller();
        scroller.scrollTop = top;
        headerScrollAnchor = Math.max(0, scroller.scrollTop);
        lastGalleryScrollTop = headerScrollAnchor;
    }

    function renderGalleryTitle() {
        const fullTitle = active && showAllYears ? "Jack's all projects" : expandedTitle;
        header.dataset.expandedTitle = fullTitle;
        const label = !showAllYears && header.classList.contains("is-compact")
            ? `Jack's ${year} Projects`
            : fullTitle;
        if (galleryTitle.textContent !== label) galleryTitle.textContent = label;
    }

    function setHeaderCompact(compact) {
        header.classList.toggle("is-compact", compact);
        renderGalleryTitle();
        headerScrollAnchor = Math.max(0, projectScroller().scrollTop);
    }

    function stopGalleryScrollFade() {
        clearTimeout(galleryScrollIdle);
        belt.classList.remove("is-gallery-scrolling");
    }

    function syncGalleryOnScroll(event) {
        if (!active || previewScrollTop !== null || event.currentTarget !== (portraitRotation ? groups : window)) return;
        const scrollTop = Math.max(0, projectScroller().scrollTop);
        if (scrollTop !== lastGalleryScrollTop) {
            lastGalleryScrollTop = scrollTop;
            belt.classList.add("is-gallery-scrolling");
            clearTimeout(galleryScrollIdle);
            galleryScrollIdle = setTimeout(stopGalleryScrollFade, 180);
        }
        const compact = header.classList.contains("is-compact");
        const distance = scrollTop - headerScrollAnchor;
        const shouldExpand = showAllYears ? scrollTop === 0 : distance <= -headerScrollThreshold;
        if (compact ? shouldExpand : distance >= headerScrollThreshold) {
            setHeaderCompact(!compact);
            return;
        }
        headerScrollAnchor = compact ? Math.max(headerScrollAnchor, scrollTop) : Math.min(headerScrollAnchor, scrollTop);
    }

    // A short list can fit after the title shrinks, so pulling down may never fire a scroll event.
    function canPullHeader(target) {
        const pullStart = showAllYears ? 0 : headerScrollThreshold;
        return active && previewScrollTop === null && header.classList.contains("is-compact") &&
            !belt.contains(target) && projectScroller().scrollTop <= pullStart;
    }

    function clearHeaderPull() {
        headerPull = null;
    }

    mainFrame.addEventListener("touchstart", (event) => {
        clearHeaderPull();
        if (event.touches.length !== 1 || !canPullHeader(event.target)) return;
        const { clientX, clientY } = event.touches[0];
        headerPull = { x: clientX, y: clientY };
    }, { passive: true });
    mainFrame.addEventListener("touchmove", (event) => {
        if (!headerPull || event.touches.length !== 1 || !canPullHeader(event.target)) return;
        const { x, y } = gestureOffset(event.touches[0], headerPull);
        if (y < headerScrollThreshold || y <= Math.abs(x)) return;
        clearHeaderPull();
        setHeaderCompact(false);
    }, { passive: true });
    mainFrame.addEventListener("touchend", clearHeaderPull, { passive: true });
    mainFrame.addEventListener("touchcancel", clearHeaderPull, { passive: true });
    mainFrame.addEventListener("wheel", (event) => {
        if (!event.ctrlKey && event.deltaY < -Math.abs(event.deltaX) && canPullHeader(event.target)) {
            setHeaderCompact(false);
        }
    }, { passive: true });

    window.addEventListener("scroll", syncGalleryOnScroll, { passive: true });
    groups.addEventListener("scroll", syncGalleryOnScroll, { passive: true });

    function syncPortraitOrientation() {
        let rotation = 0;
        if (active && coarsePointer.matches) {
            const { type, angle } = screenOrientation ?? {};
            // Older iOS versions expose the angle on window instead.
            const turn = angle === 90 ? 90 : angle === 270 ? -90 : window.orientation;
            if (landscapeViewport.matches && (type?.startsWith("landscape") || Math.abs(turn) === 90)) {
                rotation = Math.abs(turn) === 90 ? turn : type === "landscape-secondary" ? -90 : 90;
            } else if (!landscapeViewport.matches && (type === "portrait-secondary" || Math.abs(turn) === 180)) {
                rotation = 180;
            }
        }
        if (rotation === portraitRotation) return;

        const scrollTop = previewScrollTop ?? projectScroller().scrollTop;
        clearHeaderPull();
        portraitRotation = rotation;
        if (rotation) {
            root.dataset.portraitRotation = rotation;
            root.style.setProperty("--mobile-portrait-turn", `${rotation}deg`);
        } else {
            delete root.dataset.portraitRotation;
            root.style.removeProperty("--mobile-portrait-turn");
        }
        if (gesture?.dragging && gesture.modelStep) stopTravel();
        gesture = null;
        stopCoasting();
        if (active) {
            syncHeaderHeight();
            if (previewScrollTop === null || rotation) scrollProjectsTo(scrollTop);
            alignYear(year);
        }
    }

    landscapeViewport.addEventListener("change", syncPortraitOrientation);
    screenOrientation?.addEventListener("change", syncPortraitOrientation);
    window.addEventListener("orientationchange", syncPortraitOrientation);

    function gestureOffset(event, start) {
        const x = event.clientX - start.x;
        const y = event.clientY - start.y;
        if (portraitRotation === 90) return { x: y, y: -x };
        if (portraitRotation === -90) return { x: -y, y: x };
        if (portraitRotation === 180) return { x: -x, y: -y };
        return { x, y };
    }

    const fallbackOffsets = count === 1 ? [0] : [-1, 0, 1];
    const fallbackPlates = fallbackOffsets.map((offset) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        const digits = createMobileYearDigits();
        button.type = "button";
        button.className = "mobile-year-button";
        if (count === 2 && offset === -1) {
            button.setAttribute("aria-hidden", "true");
            button.tabIndex = -1;
        }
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
        const years = fallbackOffsets.map((offset) => yearAt(year, offset));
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
        const viewport = document.createElement("span");
        viewport.className = "mobile-project-image-viewport";
        thumbnail.append(viewport);
        const projectKey = project.dashboardKey || `${project.year}::${project.name}`;
        let baseScale = thumbnailScales.get(projectKey);
        if (baseScale === undefined) {
            baseScale = 0.8 + Math.random() * 0.2;
            thumbnailScales.set(projectKey, baseScale);
        }
        setThumbnailDrift(thumbnail, baseScale);
        if (thumbnailObserver) thumbnailObserver.observe(thumbnail);
        else thumbnail.classList.add("is-drifting");

        const initials = name.split(/\s+/).slice(0, 2).map((word) => word[0]).join("");
        const thumbnailUrl = getProjectThumbnail(project);
        if (thumbnailUrl) {
            const image = document.createElement("img");
            image.alt = "";
            image.loading = "lazy";
            image.decoding = "async";
            image.addEventListener("load", () => {
                const gradient = getProjectThumbnailGradient(image);
                if (gradient) thumbnail.style.setProperty("--mobile-thumbnail-fill", gradient);
            }, { once: true });
            image.addEventListener("error", () => { viewport.textContent = initials; }, { once: true });
            image.src = thumbnailUrl;
            viewport.append(image);
        } else {
            viewport.textContent = initials;
        }

        const label = document.createElement("span");
        label.className = "mobile-project-name";
        label.textContent = name;
        const text = document.createElement("span");
        text.className = "mobile-project-text";
        text.append(label);
        const subtitleText = formatProjectSubtitle(project.subtitleTags);
        if (subtitleText) {
            const subtitle = document.createElement("span");
            subtitle.className = "mobile-project-subtitle";
            subtitle.id = `mobile-subtitle-${encodeURIComponent(projectKey)}`;
            subtitle.textContent = subtitleText;
            button.setAttribute("aria-describedby", subtitle.id);
            text.append(subtitle);
        }
        const chevron = document.createElement("span");
        chevron.className = "mobile-project-chevron";
        chevron.setAttribute("aria-hidden", "true");
        button.append(thumbnail, text, chevron);
        let touchStart = null;
        let pendingTap = 0;
        button.addEventListener("pointerdown", (event) => {
            if (portraitRotation && event.isPrimary && event.pointerType === "touch") {
                touchStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
            }
        });
        button.addEventListener("pointercancel", () => { touchStart = null; });
        button.addEventListener("pointerup", (event) => {
            if (touchStart?.id !== event.pointerId) return;
            const distance = Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y);
            touchStart = null;
            if (distance >= 8) return;
            // A browser can swallow the next synthesized click after a swipe in the rotated view.
            pendingTap = setTimeout(() => {
                if (button.isConnected) openProject(project, { button });
            }, 80);
        });
        button.addEventListener("click", () => {
            clearTimeout(pendingTap);
            openProject(project, { button });
        });
        item.append(button);
        return item;
    }

    function createProjectList(entries) {
        const list = document.createElement("ul");
        list.className = "mobile-project-list";
        list.append(...entries.map(createProjectRow));
        return list;
    }

    function renderProjects({ resetScroll = false } = {}) {
        heading.hidden = showAllYears;
        heading.textContent = showAllYears ? "" : String(year);
        projectSection.setAttribute("aria-labelledby", showAllYears ? galleryTitle.id : heading.id);
        renderGalleryTitle();
        syncHeaderHeight();
        if (!projectsByYear) return;
        thumbnailObserver?.disconnect();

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
        if (resetScroll) scrollProjectsTo(0);
    }

    allYearsButton.addEventListener("click", () => {
        if (!active) return;
        stopCoasting();
        header.classList.remove("is-compact");
        showAllYears = !showAllYears;
        onSelectYear(showAllYears ? null : year);
        renderYears();
        renderProjects({ resetScroll: true });
        if (!gesture?.dragging) alignYear(year);
    });

    function openProject(project, { button = null, source } = {}) {
        if (!active || dialog.open) return;
        const name = displayName(project.name);
        const [url] = sanitizeProjectUrls(project.URLs);
        opener = button;
        title.textContent = name;
        dialog.dataset.previewLayout = getMobilePreviewLayout(project.name, url);
        frame.title = `${name} preview`;
        frame.hidden = !url;
        emptyPreview.hidden = Boolean(url);
        external.hidden = !url;
        if (url) {
            external.href = tagGalleryProjectUrl(url);
            frame.src = url;
        } else {
            external.removeAttribute("href");
        }
        previewScrollTop = Math.max(0, projectScroller().scrollTop);
        stopGalleryScrollFade();
        root.style.setProperty("--mobile-preview-scroll-top", `${previewScrollTop}px`);
        root.classList.add("is-mobile-preview-open");
        dialog.showModal();
        onOpenProject(project, source);
    }

    closeButton.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        if (dialog.open) return;
        const scrollTop = previewScrollTop;
        previewScrollTop = null;
        root.classList.remove("is-mobile-preview-open");
        root.style.removeProperty("--mobile-preview-scroll-top");
        if (active && scrollTop !== null) scrollProjectsTo(scrollTop);
        frame.removeAttribute("src");
        onCloseProject();
        if (active) {
            const focusTarget = showAllYears ? allYearsButton : heading;
            (opener?.isConnected ? opener : focusTarget).focus({ preventScroll: true });
        }
        opener = null;
    });

    function setCenteredYear(nextYear, focusSelected = false) {
        const changed = showAllYears || year !== nextYear;
        if (!changed && !focusSelected) return;
        if (showAllYears) header.classList.remove("is-compact");
        showAllYears = false;
        year = nextYear;
        if (changed) {
            onSelectYear(year);
            renderProjects({ resetScroll: true });
        }
        renderYears(focusSelected && !getTimeline().ready);
    }

    function selectYear(nextYear, { focusSelected = false } = {}) {
        if (!isTimelineYear(nextYear)) return;
        stopCoasting();
        if (alignment && alignment.year !== Number(nextYear)) stopTravel();
        setCenteredYear(Number(nextYear), focusSelected);
        alignYear(year, { focusSelected });
    }

    function alignYear(centerYear, { focusSelected = false, followCenter = false } = {}) {
        alignment = { year: centerYear, focusSelected, followCenter, lastVersion: -1, steps: 0 };
        syncTimeline(getTimeline());
    }

    function syncTimeline(data) {
        const motion = gesture?.dragging ? gesture : coast;
        const currentInput = gesture || coast;
        const showModel = active && data.ready && data.horizontal && (!currentInput || currentInput.modelStep !== 0);
        belt.classList.toggle("is-mobile-model-ready", showModel);
        if (!showModel) return;

        const slots = data.timelineSlots;
        const anchor = getCenteredTimelineSlot(slots);
        const center = yearForOrdinal(anchor.ordinal);
        if (!showAllYears && (motion || alignment?.followCenter)) setCenteredYear(center);
        if (data.moving || motion || !alignment || alignment.lastVersion === data.version) return;

        // Phase increases as a plate travels left across the front of the model.
        const offset = yearDistance(center, alignment.year);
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

    function stopCoasting() {
        if (coast) {
            cancelAnimationFrame(coast.frame);
            coast = null;
            stopTravel();
        }
        belt.style.removeProperty("--mobile-belt-drag");
    }

    function moveBelt(motion, position) {
        if (motion.modelStep) {
            travel((position - motion.position) * motion.modelStep);
        } else {
            const steps = Math.round(position);
            belt.style.setProperty("--mobile-belt-drag", `${(steps - position) * motion.plateDistance}px`);
            setCenteredYear(yearAt(motion.origin, steps));
        }
        motion.position = position;
    }

    function coastToYear(finished, steps) {
        const start = finished.position;
        const target = yearAt(finished.origin, steps);
        const duration = 250 + 85 * Math.max(0, Math.abs(steps) - 1);
        const started = performance.now();

        function glide(now) {
            const progress = Math.min(1, (now - started) / duration);
            moveBelt(finished, start + (steps - start) * (1 - (1 - progress) ** 3));
            if (progress < 1) {
                finished.frame = requestAnimationFrame(glide);
                return;
            }
            coast = null;
            belt.style.removeProperty("--mobile-belt-drag");
            const data = getTimeline();
            if (finished.modelStep && data.ready && data.horizontal) alignYear(target, { followCenter: true });
            else selectYear(target);
        }

        coast = finished;
        finished.frame = requestAnimationFrame(glide);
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
            } else {
                alignYear(year);
            }
            return;
        }
        suppressClickUntil = performance.now() + 350;
        const reduced = motionPreference.matches;
        const { x: distance } = gestureOffset(event, finished);
        const flingThreshold = Math.max(20, finished.pixelsPerYear * 0.225);
        const recent = !reduced && event.type === "pointerup" && Math.abs(distance) >= flingThreshold &&
            finished.samples.find(({ time }) => event.timeStamp - time <= 100);
        const velocity = recent ? (distance - recent.offset) / Math.max(24, event.timeStamp - recent.time) : 0;
        const projected = finished.position - velocity * 150 / finished.pixelsPerYear;
        const limit = Math.min(count - 1, 3);
        const steps = Math.max(-limit, Math.min(limit, Math.round(projected)));
        if (reduced) selectYear(yearAt(finished.origin, steps));
        else coastToYear(finished, steps);
    }

    belt.addEventListener("pointerdown", (event) => {
        if (!active || !event.isPrimary || event.button !== 0 || count === 1) return;
        stopCoasting();
        if (alignment) {
            stopTravel();
            alignment = null;
        }
        const data = getTimeline();
        syncTimeline(data);
        const modelStep = data.ready && data.horizontal ? data.degreesPerLap / data.timelineSlots.length : 0;
        const origin = modelStep ? yearForOrdinal(getCenteredTimelineSlot(data.timelineSlots).ordinal) : year;
        suppressClickUntil = 0;
        const plate = event.pointerType === "touch"
            ? event.target.closest(".mobile-year-button, .timeList > li[data-year]")
            : null;
        gesture = {
            id: event.pointerId, x: event.clientX, y: event.clientY, plate, modelStep, origin,
            position: 0, pixelsPerYear: belt.clientWidth / 3,
            plateDistance: modelStep ? 0 : fallback.children[1].offsetLeft - fallback.children[0].offsetLeft,
            dragging: false, samples: [{ offset: 0, time: event.timeStamp }],
        };
    });
    belt.addEventListener("pointermove", (event) => {
        if (gesture?.id !== event.pointerId) return;
        const { x: dx, y: dy } = gestureOffset(event, gesture);
        if (!gesture.dragging) {
            if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) gesture = null;
            if (!gesture || Math.abs(dx) < 8) return;
            gesture.dragging = true;
            setCenteredYear(gesture.origin);
            belt.setPointerCapture(event.pointerId);
        }

        gesture.samples = gesture.samples.filter(({ time }) => event.timeStamp - time <= 100);
        gesture.samples.push({ offset: dx, time: event.timeStamp });
        moveBelt(gesture, Math.max(-1, Math.min(1, -dx / gesture.pixelsPerYear)));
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
            syncPortraitOrientation();
            if (active) {
                headerScrollAnchor = Math.max(0, projectScroller().scrollTop);
                lastGalleryScrollTop = headerScrollAnchor;
                onSelectYear(showAllYears ? null : year);
                renderYears();
                renderProjects();
                headerResizeObserver.observe(header);
                alignYear(year);
            } else {
                stopGalleryScrollFade();
                headerResizeObserver.disconnect();
                root.style.removeProperty("--mobile-title-height");
                header.classList.remove("is-compact");
                renderGalleryTitle();
                gesture = null;
                alignment = null;
                stopCoasting();
                if (dialog.open) dialog.close();
                syncTimeline(getTimeline());
            }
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
