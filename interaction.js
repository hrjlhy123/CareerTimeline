import {
    getData,
    subscribeTimelineFrame,
    queueTimelineScroll,
    clearTimelineScrollQueue,
    MOBILE_TIMELINE_QUERY,
    queueMobileTimelineTravel,
} from "./3D_model.js";
import { createBoardLabelProjector, createCanvasProjector, getRotations, projectBoardOutline } from "./tools/calculate.js";
import { TIMELINE_CONFIG } from "./timeline.config.js";
import { yearForOrdinal, isTimelineYear, getYearTheme } from "./tools/timeline-years.js";
import { getCenteredTimelineSlot, getMobileTimelinePlateVisibility } from "./tools/timeline-layout.js";
import { renderArchitectureSvg } from "./tools/architecture-diagrams.js";
import { initArchitectureLens } from "./tools/architecture-lens.js";
import { createProjectConnection } from "./tools/project-connection.js";
import {
    createIframeRotators,
    findDefaultPortfolioProjectIndex,
    findProjectIndexFromLink,
    formatProjectSubtitle,
    isMobileProjectName,
    sanitizeProjectUrl,
    sanitizeProjectUrls,
} from "./tools/project-preview.js";
import { GALLERY_PROJECT_SOURCE, getProjectEntrySource, tagGalleryProjectUrl } from "./tools/project-source.js";
import { getProjectThumbnail, getProjectThumbnailOrientation } from "./tools/project-thumbnails.js";
import { createProjectBubbleMotion, createProjectBubbleTransition } from "./tools/project-bubble-transition.js";
import { initPortfolioPrint } from "./tools/portfolio-print.js";
import { createMobileGallery, createMobileYearDigits, setMobileYearDigits } from "./tools/mobile-gallery.js";
import { initProjectListEdgeScroll, scrollProjectListWithWheel } from "./tools/project-list-scroll.js";

const TAPE_ASSETS = {
    tape: {
        avif: new URL("./resources/tape.avif", import.meta.url).href,
        webp: new URL("./resources/tape.webp", import.meta.url).href,
        png: new URL("./resources/tape.png", import.meta.url).href,
    },
    tape_2: {
        avif: new URL("./resources/tape_2.avif", import.meta.url).href,
        webp: new URL("./resources/tape_2.webp", import.meta.url).href,
        png: new URL("./resources/tape_2.png", import.meta.url).href,
    },
};

"use strict";
window.addEventListener("DOMContentLoaded", async () => {

    const YEAR_LABEL_POP_Z = 2.5;
    const YEAR_LABEL_X_PARALLAX = 0.25;
    const YEAR_LABEL_Y_PARALLAX = 1.00;

    const timeList = document.querySelector("ul.timeList");
    const timelineGlow = document.querySelector(".mobile-timeline-glow");
    const timelineGlowPath = timelineGlow.querySelector("path");
    const mobileMedia = matchMedia(MOBILE_TIMELINE_QUERY);
    let mobileGallery;
    let li = [];
    let selectedTimelineYear = null;
    let hoveredTimelineYear = null;

    function syncTimelineSlot(item, ordinal) {
        const slotYear = String(yearForOrdinal(ordinal));

        if (item.dataset.year !== slotYear) {
            item.dataset.year = slotYear;
            item.firstElementChild.textContent = slotYear;
            setMobileYearDigits(item.lastElementChild, slotYear);
            item.setAttribute("aria-label", `Show projects from ${slotYear}`);
            for (const [name, value] of Object.entries(getYearTheme(slotYear))) {
                item.style.setProperty(name, value);
            }
        }

        item.dataset.ordinal = String(ordinal);
        item.classList.toggle("is-project-hovered", slotYear === hoveredTimelineYear);
    }

    function ensureTimelineSlots(count) {
        if (li.length === count) return;

        li = Array.from({ length: count }, (_, slotIndex) => {
            const item = document.createElement("li");
            item.dataset.slot = String(slotIndex);
            item.setAttribute("role", "button");
            item.tabIndex = -1;
            item.style.left = "0";
            item.style.top = "0";
            const desktopDigits = document.createElement("span");
            item.append(desktopDigits, createMobileYearDigits());
            return item;
        });
        timeList.replaceChildren(...li);
    }
    const dom = {
        projectShowcase: document.querySelector("div.projectShowcase"),
        projectList: document.querySelector("div.projectList"),
        iframes: document.querySelector("div.iframes"),
        hotzoneList: document.querySelector(".hotzone-list"),
        backButton: document.querySelector(".project-back-button"),
        backIcon: document.querySelector(".project-back-icon"),
        backLightGradient: document.querySelector("#projectBackLightGradient"),
        metricFills: Array.from(document.querySelectorAll(".metric-fill")),
        title: document.querySelector("div.title > p.title")
    };

    // Global Illumination

    // const lightDebugDot = document.createElement("div");
    // lightDebugDot.style.cssText = `
    //     position: fixed;
    //     width: 10px;
    //     height: 10px;
    //     border-radius: 999px;
    //     background: red;
    //     z-index: 99999;
    //     pointer-events: none;
    //     transform: translate(-50%, -50%);
    // `;
    // document.body.appendChild(lightDebugDot);

    const pointerLight = {
        x: window.innerWidth * 0.32,
        y: window.innerHeight * 0.12,
        hasPointer: false,
        projectCard: null,
        dirty: true,
    };
    let litProjectCard = null;

    const clamp = (value, min, max) => {
        return Math.min(Math.max(value, min), max);
    };

    function getGlobalLightForElement(el, options = {}) {
        if (!el) return null;

        const rect = el.getBoundingClientRect();

        if (rect.width === 0 || rect.height === 0) return null;

        const {
            defaultLightX = rect.left + rect.width * 0.32,
            defaultLightY = rect.top + rect.height * 0.12,
            range = 420,
            minInfluence = 0.18,
            xStrength = 30,
            yStrength = 22,
            yBias = -6,
            alphaBase = 0.42,
            alphaInfluence = 0.24,
            alphaExtra = 0,
        } = options;

        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;

        const lightSourceX = pointerLight.hasPointer
            ? pointerLight.x
            : defaultLightX;

        const lightSourceY = pointerLight.hasPointer
            ? pointerLight.y
            : defaultLightY;

        const dx = lightSourceX - centerX;
        const dy = lightSourceY - centerY;

        const distance = Math.hypot(dx, dy) || 1;

        const nx = dx / distance;
        const ny = dy / distance;

        const influence = clamp(
            1 - distance / range,
            minInfluence,
            1
        );

        const lightX = clamp(
            50 + nx * xStrength * influence,
            18,
            82
        );

        const lightY = clamp(
            50 + yBias + ny * yStrength * influence,
            14,
            76
        );

        const lightAlpha = clamp(
            alphaBase + influence * alphaInfluence + alphaExtra,
            0.42,
            0.86
        );

        return {
            dx,
            dy,
            distance,
            nx,
            ny,
            influence,
            lightX,
            lightY,
            lightAlpha,
        };
    }

    function updateBackButtonGlobalIllumination() {
        const button = dom.backButton;
        const icon = dom.backIcon;
        const lightGradient = dom.backLightGradient;

        if (!button || !icon || !lightGradient) return;

        const light = getGlobalLightForElement(button, {
            range: 360,
            minInfluence: 0.18,
            xStrength: 34,
            yStrength: 30,
            yBias: -6,
            alphaBase: 0.42,
            alphaInfluence: 0.32,
        });

        if (!light) return;

        // 像年份牌一样：高光点移动，而不是旋转底色
        lightGradient.setAttribute("cx", `${light.lightX.toFixed(1)}%`);
        lightGradient.setAttribute("cy", `${light.lightY.toFixed(1)}%`);
        lightGradient.setAttribute("r", `${(32 + light.influence * 48).toFixed(1)}%`);

        icon.style.setProperty("--back-light-alpha", light.lightAlpha.toFixed(2));

        icon.style.setProperty(
            "--back-light-opacity",
            clamp(0.28 + light.influence * 0.56, 0.28, 0.84).toFixed(2)
        );

        icon.style.setProperty(
            "--back-shadow-alpha",
            clamp(0.10 + light.influence * 0.16, 0.10, 0.26).toFixed(2)
        );

        icon.style.setProperty(
            "--back-accent-alpha",
            clamp(0.58 + light.influence * 0.26, 0.58, 0.84).toFixed(2)
        );
    }

    function updateMetricGlobalIllumination() {
        dom.metricFills.forEach((fill) => {
            const light = getGlobalLightForElement(fill, {
                range: 360,
                minInfluence: 0.12,
                xStrength: 28,
                yStrength: 26,
                yBias: -8,
                alphaBase: 0.24,
                alphaInfluence: 0.34,
            });

            if (!light) return;

            const rect = fill.getBoundingClientRect();

            const lightSourceY = pointerLight.hasPointer
                ? pointerLight.y
                : rect.top + rect.height * 0.18;

            // 用“真实光源高度”决定光斑纵向位置，而不是用 light.lightY
            const localY = clamp(
                (lightSourceY - rect.top) / rect.height,
                -0.25,
                1.25
            );

            const mappedY = clamp(
                localY * 100,
                8,
                92
            );

            // 0 = 顶部/底部，1 = 中部
            const centerFactor = 1 - Math.abs(clamp(localY, 0, 1) - 0.5) * 2;

            const farFactor = 1 - light.influence;

            const lightRx = clamp(
                48 + farFactor * 44 + (1 - centerFactor) * 8,
                42,
                98
            );

            const lightRy = clamp(
                30 + centerFactor * light.influence * 52 + farFactor * 16,
                28,
                86
            );

            const lightAlpha = clamp(
                0.20 + light.influence * 0.36,
                0.20,
                0.62
            );

            fill.style.setProperty("--metric-light-x", `${light.lightX.toFixed(1)}%`);
            fill.style.setProperty("--metric-light-y", `${mappedY.toFixed(1)}%`);
            fill.style.setProperty("--metric-light-rx", `${lightRx.toFixed(1)}%`);
            fill.style.setProperty("--metric-light-ry", `${lightRy.toFixed(1)}%`);
            fill.style.setProperty("--metric-light-alpha", lightAlpha.toFixed(2));
        });
    }

    function updateProjectCardLighting() {
        const card = pointerLight.projectCard?.isConnected ? pointerLight.projectCard : null;
        if (litProjectCard && litProjectCard !== card) {
            litProjectCard.classList.remove("has-pointer-highlight");
            litProjectCard.style.removeProperty("--project-card-light-x");
            litProjectCard.style.removeProperty("--project-card-light-y");
        }
        litProjectCard = card;
        if (!card) return;

        const width = card.offsetWidth;
        const height = card.offsetHeight;
        const rect = card.getBoundingClientRect();
        const transform = getComputedStyle(card).transform;
        const { a, b, c, d } = new DOMMatrixReadOnly(transform === "none" ? undefined : transform);
        const determinant = a * d - b * c;
        if (!width || !height || !determinant) return;

        // The bounding box and the rotated card share a center. Undo rotation and scale around it.
        const dx = pointerLight.x - (rect.left + rect.width / 2);
        const dy = pointerLight.y - (rect.top + rect.height / 2);
        const x = clamp(width / 2 + (d * dx - c * dy) / determinant, 0, width);
        const y = clamp(height / 2 + (a * dy - b * dx) / determinant, 0, height);
        card.style.setProperty("--project-card-light-x", `${x.toFixed(1)}px`);
        card.style.setProperty("--project-card-light-y", `${y.toFixed(1)}px`);
        card.classList.add("has-pointer-highlight");
    }

    document.addEventListener("pointermove", (event) => {
        pointerLight.x = event.clientX;
        pointerLight.y = event.clientY;
        pointerLight.hasPointer = true;
        pointerLight.projectCard = event.pointerType !== "touch" && !mobileMedia.matches
            ? event.target.closest?.(".iframes > .iframe-wrapper")
            : null;
        pointerLight.dirty = true;
        scheduleTimelineOverlay();
        // lightDebugDot.style.left = `${event.clientX}px`;
        // lightDebugDot.style.top = `${event.clientY}px`;
    });

    document.addEventListener("pointerleave", () => {
        pointerLight.hasPointer = false;
        pointerLight.projectCard = null;
        pointerLight.dirty = true;
        scheduleTimelineOverlay();
    });

    function normalizeDeg(deg) {
        return ((deg % 360) + 360) % 360;
    }

    function getTimelineYearOpacity(rxDeg) {
        const angle = normalizeDeg(rxDeg);

        // 0 - 75: fully visible
        if (angle <= 75) return 1;

        // 75 - 90: fade out 1 -> 0
        if (angle < 90) {
            return 1 - (angle - 75) / 15;
        }

        // 90 - 270: hidden
        if (angle <= 270) return 0;

        // 270 - 285: fade in 0 -> 1
        if (angle < 285) {
            return (angle - 270) / 15;
        }

        // 285 - 360: fully visible
        return 1;
    }

    let timelineOverlayFrame = 0;
    let displayedTimelineVersion = -1;
    let litTimelineVersion = -1;
    function scheduleTimelineOverlay() {
        if (!timelineOverlayFrame) {
            timelineOverlayFrame = requestAnimationFrame(renderTimelineLighting);
        }
    }

    function renderTimelineOverlay() {
        const data = getData();
        if (data.ready && data.version !== displayedTimelineVersion) {
            ensureTimelineSlots(data.modelStates.length);
            const global = data.horizontal ? null : getRotations(data.matrix_world);
            const project = data.horizontal ? null : createCanvasProjector(
                data.matrix_view, data.matrix_projection, data.matrix_world, data.canvas
            );
            const mobileLabel = data.horizontal && li.length ? getComputedStyle(li[0]) : null;
            const projectBoardLabel = mobileLabel
                ? createBoardLabelProjector(data, parseFloat(mobileLabel.width), parseFloat(mobileLabel.height))
                : null;

            // The GPU has just submitted this frame. Position all labels now.
            for (const { slotIndex, ordinal } of data.timelineSlots) {
                const item = li[slotIndex];
                const state = data.modelStates[slotIndex];
                const { center, translation, angle, deltaAngle } = state;
                syncTimelineSlot(item, ordinal);
                const plateRotation = angle.rx - deltaAngle.rx;
                let opacity, interactive, transform;
                if (data.horizontal) {
                    const plateVisibility = getMobileTimelinePlateVisibility(plateRotation);
                    transform = plateVisibility > 0 ? projectBoardLabel(state) : "";
                    opacity = transform ? 1 : 0;
                    interactive = opacity === 1 && plateVisibility > 0.92;
                } else {
                    const modelX = center.x + translation.x;
                    const modelY = center.y + translation.y;
                    const modelZ = center.z + translation.z;
                    const base = project(modelX, modelY, modelZ);
                    const pop = project(modelX, modelY, modelZ - YEAR_LABEL_POP_Z);
                    if (!base || !pop) continue;

                    const x = base.x + (pop.x - base.x) * YEAR_LABEL_X_PARALLAX;
                    const y = base.y + (pop.y - base.y) * YEAR_LABEL_Y_PARALLAX;
                    const rx = plateRotation * 180 / Math.PI;
                    const ry = (angle.ry - deltaAngle.ry) * 180 / Math.PI;
                    const rz = (angle.rz - deltaAngle.rz) * 180 / Math.PI;
                    opacity = getTimelineYearOpacity(rx);
                    interactive = opacity > 0.5;
                    transform = `
                        translate3d(${x}px, ${y}px, 0)
                        translate3d(-50%, -50%, 0)
                        rotateX(${global.rx}deg) rotateY(${global.ry}deg) rotateZ(${global.rz}deg)
                        rotateX(${rx}deg) rotateY(${ry}deg) rotateZ(${rz}deg)
                    `;
                }
                const visible = opacity > 0.01;
                item.style.transform = transform;
                item.style.opacity = opacity.toFixed(3);
                item.style.visibility = visible ? "initial" : "hidden";
                item.style.pointerEvents = interactive ? "all" : "none";
                item.tabIndex = interactive ? 0 : -1;
                item.setAttribute("aria-hidden", String(data.horizontal ? !interactive : !visible));
            }

            setCheckedTimelineYear(selectedTimelineYear);
            timeList.classList.add("is-ready");
            displayedTimelineVersion = data.version;
        }

        mobileGallery?.syncTimeline(data);
        scheduleTimelineOverlay();
    }

    function renderTimelineLighting() {
        timelineOverlayFrame = 0;
        const data = getData();
        if (data.ready && !data.horizontal && (litTimelineVersion !== data.version || pointerLight.dirty)) {
            const beltRect = data.canvas.getBoundingClientRect();
            const lights = li.map((item) => {
                const opacity = Number(item.style.opacity);
                if (opacity <= 0.01) return null;
                return getGlobalLightForElement(item, {
                    defaultLightX: beltRect.left + beltRect.width * 0.32,
                    defaultLightY: beltRect.top + beltRect.height * 0.12,
                    alphaExtra: (0.25 + opacity * 0.75) * 0.12,
                });
            });
            lights.forEach((light, index) => {
                if (!light) return;
                const style = li[index].style;
                style.setProperty("--year-light-x", `${light.lightX.toFixed(1)}%`);
                style.setProperty("--year-light-y", `${light.lightY.toFixed(1)}%`);
                style.setProperty("--year-light-alpha", light.lightAlpha.toFixed(2));
            });
            litTimelineVersion = data.version;
        }

        if (pointerLight.dirty) {
            pointerLight.dirty = false;
            updateBackButtonGlobalIllumination();
            updateMetricGlobalIllumination();
            updateProjectCardLighting();
        }
    }

    subscribeTimelineFrame(renderTimelineOverlay);

    /* Unsupervised AI content */
    function syncTimelinePerspective() {
        if (mobileMedia.matches) return;
        const canvas = document.querySelector("canvas.timelineBelt");
        const timeList = document.querySelector("ul.timeList");

        if (!canvas || !timeList) return;

        const fov = 30 * Math.PI / 180;
        const perspective = canvas.clientHeight / (2 * Math.tan(fov / 2));

        timeList.style.setProperty("--timeline-perspective", `${perspective}px`);
    }

    syncTimelinePerspective();
    window.addEventListener("resize", syncTimelinePerspective);

    let projectShowcase = document.querySelector('div.projectShowcase')
    let projectList = document.querySelector(`div.projectList`)
    let iframes = document.querySelector(`div.iframes`)
    const portfolioCardTemplate = iframes.querySelector(".portfolio-card").cloneNode(true);
    portfolioCardTemplate.classList.remove("is-auto-preview");

    let visitPreview = null;
    const visitPreviewObserver = new MutationObserver(syncDesktopVisitPage);

    function reportVisitPage(project) {
        if (window.top !== window) return;
        document.dispatchEvent(new CustomEvent("gallery-visit-page", { detail: project }));
    }

    function syncDesktopVisitPage() {
        if (mobileMedia.matches || hasInitialDeepLinkLoader()) return;
        if (visitPreview && !iframes.contains(visitPreview)) {
            visitPreview = null;
            visitPreviewObserver.disconnect();
        }
        const previewVisible = projectShowcase.classList.contains("active") &&
            visitPreview?.matches(".iframe-wrapper.active:not(.is-bubble-opening)") &&
            visitPreview.querySelector("iframe.show");
        const menu = isTimelineYear(currentRenderYear) ? { year: currentRenderYear } : null;
        reportVisitPage(previewVisible ? getProjectByWrapper(visitPreview) : menu);
    }

    // Only watch the card chosen by a visitor or opened from a share link.
    function trackDesktopPreview(wrapper) {
        visitPreviewObserver.disconnect();
        visitPreview = wrapper;
        if (wrapper) {
            const classChanges = { attributes: true, attributeFilter: ["class"] };
            visitPreviewObserver.observe(projectShowcase, classChanges);
            visitPreviewObserver.observe(iframes, { childList: true });
            visitPreviewObserver.observe(wrapper, { ...classChanges, subtree: true });
        }
        queueMicrotask(syncDesktopVisitPage);
    }

    function recordDesktopPreviewSelection(wrapper, isOpen) {
        if (!isOpen && !wrapper.classList.contains("is-picked-wrapper") &&
            !iframes.classList.contains("is-single-wrapper")) return;
        recordProjectView(getProjectByWrapper(wrapper));
        trackDesktopPreview(wrapper);
    }

    document.addEventListener("deep-link-loader-finished", syncDesktopVisitPage);

    // Physical slots are reused, so read the displayed year on activation.
    timeList.addEventListener("click", (event) => {
        const item = event.target.closest("li[data-year]");
        if (!item || !timeList.contains(item) || item.getAttribute("aria-hidden") === "true") return;
        const year = item.dataset.year;
        if (!isTimelineYear(year)) return;
        if (mobileMedia.matches) {
            mobileGallery?.selectYear(year, { focusSelected: event.detail === 0 });
            return;
        }
        stopCenterTimelineYear();
        clearPickedAutoOpen();
        setCheckedTimelineYear(year);
        projectShowcase.classList.remove("active");
        trackDesktopPreview(null);
        clearPinnedProjectUrl();
        getProjects(year);

        const rand = (Date.now() % 1000) / 1000;
        document.body.style.setProperty("--rand-global", rand.toFixed(3));
    });

    timeList.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const item = event.target.closest("li[data-year]");
        if (item && timeList.contains(item)) {
            event.preventDefault();
            item.click();
        }
    });

    /* Unsupervised AI content */
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    let showcaseEventsBound = false;
    let animating = false;
    let openingId = 0;
    let previewAnimationCleanup = null;
    let projectThumbnailPopover;
    let hideProjectThumbnail = () => {};
    const projectBubbleTransition = createProjectBubbleTransition();

    const setWrappersPointerEvents = (wrappers, value) => {
        wrappers.forEach((wrapper) => {
            wrapper.style.pointerEvents = value;
        });
    };

    function cancelPreviewAnimation() {
        openingId++;
        animating = false;
        projectBubbleTransition.cancel();
        const cleanup = previewAnimationCleanup;
        previewAnimationCleanup = null;
        cleanup?.();
    }

    function flyProjectBubble(source, wrapper) {
        if (!source) return;

        // Measure the expanded card after its final styles have been applied.
        const previousTransition = wrapper.style.transition;
        wrapper.style.transition = "none";
        const destination = wrapper.getBoundingClientRect();
        wrapper.style.transition = previousTransition;

        if (projectBubbleTransition.open(source, wrapper, destination)) loadIframe(wrapper);
    }

    function finishPreviewAnimation(id) {
        if (id !== openingId) return;
        animating = false;
        const cleanup = previewAnimationCleanup;
        previewAnimationCleanup = null;
        cleanup?.();
    }

    function setPortfolioLayout(card, open) {
        projectShowcase.classList.toggle("active", open);
        card.classList.toggle("active", open);
    }

    function setPortfolioFace(card, open) {
        setPortfolioLayout(card, open);
        card.classList.toggle("effect-ready", open);
        card.querySelector("iframe").classList.toggle("show", open);
    }

    async function turnPortfolioCard(card, open) {
        const id = openingId;
        card.classList.remove("is-auto-preview");
        if (open) loadIframe(card);
        if (!iframes.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
            setPortfolioFace(card, open);
            return;
        }

        // The back and the expanded preview have different centers at each breakpoint.
        // Rotate their common parent so the card's own scale and positioning stay intact.
        const host = iframes.getBoundingClientRect();
        function measureFace() {
            const { left, top, width, height } = card.getBoundingClientRect();
            return { x: left + width / 2 - host.left, y: top + height / 2 - host.top, width, height };
        }
        const from = measureFace();
        setPortfolioLayout(card, open);
        const to = measureFace();
        setPortfolioLayout(card, !open);
        const preview = open ? to : from;
        const perspective = Math.max(from.width, to.width) * 2.4;

        let turn;
        card.classList.add("is-turning");
        previewAnimationCleanup = () => {
            turn?.cancel();
            card.classList.remove("is-turning");
        };
        function turnFace({ x, y, width, height }, outgoing) {
            const transformOrigin = `${x}px ${y}px`;
            // Match both edges at the preview center. The tall back zooms out
            // early so the spin stays visible even when it starts below the fold.
            const edgeScale = 0.5 * preview.height / (outgoing ? height : width);
            const frames = Array.from({ length: 9 }, (_, index) => {
                const progress = index / 8;
                const distance = outgoing ? 1 - progress : progress;
                const travel = 1 - distance ** 6;
                const dx = (preview.x - x) * travel;
                const dy = (preview.y - y) * travel;
                const scale = 1 + (edgeScale - 1) * travel;
                const spin = (outgoing ? 0 : 135) + 135 * progress;
                const tilt = (outgoing ? 0 : 90) - 90 * progress;
                // Mount the opposite face a quarter turn sideways so the
                // 270-degree screen rotation lands with upright content.
                return {
                    transformOrigin,
                    transform: `translate(${dx}px, ${dy}px) scale(${scale}) perspective(${perspective}px) ` +
                        `rotateZ(${spin}deg) rotateY(${tilt}deg) rotate(${outgoing ? 0 : 90}deg)`,
                };
            });
            turn = iframes.animate(frames, {
                duration: 340 / 1.5, easing: outgoing ? "ease-in" : "ease-out", fill: "both",
            });
            return turn.finished;
        }

        try {
            // Both halves rotate counterclockwise. Swap faces edge-on to keep text readable.
            await turnFace(from, true);
            if (id !== openingId || !card.isConnected) return;
            turn.cancel();
            setPortfolioFace(card, open);
            await turnFace(to, false);
        } catch (error) {
            if (error.name !== "AbortError") throw error;
        } finally {
            finishPreviewAnimation(id);
        }
    }

    const closeProjectShowcase = async () => {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframeWrappers = Array.from(
            document.querySelectorAll(".iframes > .iframe-wrapper")
        );

        if (!projectShowcase || !iframeWrappers.length) return;
        trackDesktopPreview(null);
        clearPinnedProjectUrl();
        clearPickedAutoOpen();
        if (iframeWrappers[0].classList.contains("portfolio-card")) {
            return turnPortfolioCard(iframeWrappers[0], false);
        }
        animating = true;
        const currentOpeningId = openingId;

        setWrappersPointerEvents(iframeWrappers, "none");
        previewAnimationCleanup = () => setWrappersPointerEvents(iframeWrappers, "initial");

        for (let i = iframeWrappers.length - 1; i >= 0; i--) {
            if (currentOpeningId !== openingId) return;
            const wrapper = iframeWrappers[i];
            wrapper.classList.remove("effect-ready");
            wrapper.querySelector("iframe")?.classList.remove("show");
            await sleep(50);
        }

        await sleep(150);
        if (currentOpeningId !== openingId) return;

        for (let i = iframeWrappers.length - 1; i >= 0; i--) {
            const wrapper = iframeWrappers[i];
            wrapper.classList.remove("active");
        }

        projectShowcase?.classList.remove("active");

        clearPickedIframeWrapper({ deactivate: false, clearChecked: false, cancelAnimation: false });

        await sleep(300);
        finishPreviewAnimation(currentOpeningId);
    }

    function showAndLoadIframe(wrapper) {
        if (!wrapper || !wrapper.isConnected) return;

        loadIframe(wrapper);
        wrapper.querySelector("iframe")?.classList.add("show");
    }

    function waitForWrapperGeometryTransition(wrapper, fallback = 430) {
        return new Promise((resolve) => {
            if (!wrapper) {
                resolve();
                return;
            }

            const watchedProperties = new Set([
                "left",
                "bottom",
                "width",
                "height",
                "transform",
                "padding"
            ]);

            let done = false;

            const finish = () => {
                if (done) return;

                done = true;
                clearTimeout(timer);
                wrapper.removeEventListener("transitionend", onEnd);
                wrapper.removeEventListener("transitioncancel", finish);

                resolve();
            };

            const onEnd = (event) => {
                if (event.target !== wrapper) return;
                if (!watchedProperties.has(event.propertyName)) return;

                finish();
            };

            const timer = window.setTimeout(finish, fallback);

            wrapper.addEventListener("transitionend", onEnd);
            wrapper.addEventListener("transitioncancel", finish);
        });
    }

    function expandAllIframeWrappers(iframes, options = {}) {
        const { loadAll = true } = options;

        if (!iframes) return;

        const wrappers = Array.from(
            iframes.querySelectorAll(".iframe-wrapper[data-index]")
        );

        if (!wrappers.length) return;

        applyStackVars(iframes, wrappers.length);

        wrappers.forEach((wrapper) => {
            wrapper.classList.add("active", "effect-ready");

            if (loadAll) {
                showAndLoadIframe(wrapper);
            }
        });
    }

    function enterSingleProjectPreviewState(wrapper) {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");

        if (!projectShowcase || !iframes || !wrapper) return false;

        // 关键：先强制回到 file1 状态
        projectShowcase.classList.remove("active");

        iframes.classList.remove(
            "has-picked-wrapper",
            "is-mode-switching"
        );

        wrapper.classList.remove(
            "active",
            "effect-ready",
            "is-picked-wrapper",
            "is-dashboard-pinned"
        );

        wrapper.querySelector("iframe")?.classList.remove("show");

        clearIframeWrapperHoverState();
        clearIframeHoverProjectList();
        updateDashboardFromWrapper(wrapper);

        // 强制浏览器立刻吃到 not(.active) 的 file1 样式
        void wrapper.offsetWidth;

        return true;
    }

    async function openSingleIframeWrapper(wrapper, bubbleSource = null) {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");

        if (!projectShowcase || !iframes || !wrapper) return false;
        if (!wrapper.isConnected || !iframes.contains(wrapper)) return false;

        clearPickedAutoOpen();

        const currentOpeningId = openingId;

        // 关键：single wrapper 不走位移动画，避免经过 left:50% 中间状态
        const previousTransition = wrapper.style.transition;
        wrapper.style.transition = "none";
        const restoreTransition = () => {
            if (previousTransition) wrapper.style.transition = previousTransition;
            else wrapper.style.removeProperty("transition");
        };
        previewAnimationCleanup = restoreTransition;

        iframes.classList.remove(
            "has-picked-wrapper",
            "is-single-preopen",
            "is-mode-switching"
        );

        projectShowcase.classList.add("active");

        applyStackVars(
            iframes,
            iframes.querySelectorAll(".iframe-wrapper").length
        );

        wrapper.classList.remove("effect-ready");
        wrapper.classList.add("active");

        if (bubbleSource) setDashboardHoverWrapper(wrapper);
        else updateDashboardFromWrapper(wrapper);

        // 强制浏览器立刻计算最终位置
        void wrapper.offsetWidth;
        flyProjectBubble(bubbleSource, wrapper);

        // 下一帧恢复 transition，后续关闭/其它动画不受影响
        requestAnimationFrame(() => {
            if (currentOpeningId !== openingId) return;
            restoreTransition();
        });

        // 等最终布局画出来之后再加载 iframe，避免 iframe 抢主线程
        await waitForNextPaint(2);

        if (currentOpeningId !== openingId) return true;
        if (!wrapper.isConnected) return true;
        if (!wrapper.classList.contains("active")) return true;

        showAndLoadIframe(wrapper);

        requestAnimationFrame(() => {
            if (currentOpeningId !== openingId) return;
            if (!wrapper.isConnected) return;
            if (!wrapper.classList.contains("active")) return;

            wrapper.classList.add("effect-ready");
            finishPreviewAnimation(currentOpeningId);
        });

        return true;
    }

    function activateOtherWrappersAfterPicked(pickedWrapper, delay = 650) {
        const iframes = pickedWrapper?.closest(".iframes");

        if (!iframes) return;

        const token = ++pickedExpandToken;

        window.setTimeout(() => {
            if (token !== pickedExpandToken) return;

            const projectShowcase = document.querySelector("div.projectShowcase");

            if (!projectShowcase?.classList.contains("active")) return;
            if (!iframes.classList.contains("has-picked-wrapper")) return;
            if (!pickedWrapper.isConnected) return;
            if (!pickedWrapper.classList.contains("is-picked-wrapper")) return;

            const wrappers = Array.from(
                iframes.querySelectorAll(".iframe-wrapper[data-index]")
            );

            applyStackVars(iframes, wrappers.length);

            const others = wrappers.filter((wrapper) => wrapper !== pickedWrapper);

            others.forEach((wrapper, index) => {
                window.setTimeout(() => {
                    if (token !== pickedExpandToken) return;
                    if (!wrapper.isConnected) return;
                    if (!iframes.classList.contains("has-picked-wrapper")) return;
                    if (!pickedWrapper.classList.contains("is-picked-wrapper")) return;

                    wrapper.classList.add("active");

                    window.setTimeout(() => {
                        if (token !== pickedExpandToken) return;
                        if (!wrapper.isConnected) return;
                        if (!wrapper.classList.contains("active")) return;

                        wrapper.classList.add("effect-ready");
                        showAndLoadIframe(wrapper);
                    }, 260 + index * 350);
                }, index * 80);
            });
        }, delay);
    }

    const openProjectShowcase = async () => {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframeWrappers = Array.from(
            document.querySelectorAll(".iframes > .iframe-wrapper")
        );

        if (!projectShowcase || !iframeWrappers.length) return;
        clearPickedAutoOpen();
        applyStackVars(iframes, iframeWrappers.length);

        if (iframeWrappers[0].classList.contains("portfolio-card")) {
            cancelDefaultAutoOpen();
            return turnPortfolioCard(iframeWrappers[0], true);
        }

        animating = true;

        const currentOpeningId = openingId;

        setWrappersPointerEvents(iframeWrappers, "none");
        previewAnimationCleanup = () => setWrappersPointerEvents(iframeWrappers, "initial");

        projectShowcase.classList.add("active");

        // 第一阶段：只做卡牌展开，不加载 iframe
        for (let i = iframeWrappers.length - 1; i >= 0; i--) {
            if (currentOpeningId !== openingId) return;

            const wrapper = iframeWrappers[i];

            wrapper.classList.add("active");

            await sleep(50);
        }

        await sleep(450);

        // 第二阶段：先只显示卡片外壳，不立刻加载全部 iframe
        for (let i = iframeWrappers.length - 1; i >= 0; i--) {
            if (currentOpeningId !== openingId) return;

            const wrapper = iframeWrappers[i];

            wrapper.classList.add("effect-ready");

            await sleep(50);
        }

        if (currentOpeningId !== openingId) return;
        // 第三阶段：只先加载第一张，避免 4 个 iframe / PDF 同时抢主线程
        const firstWrapper = iframeWrappers[0];
        showAndLoadIframe(firstWrapper);

        // 其他 iframe 延迟加载
        iframeWrappers.slice(1).forEach((wrapper, index) => {
            window.setTimeout(() => {
                if (currentOpeningId !== openingId) return;
                if (!projectShowcase.classList.contains("active")) return;
                showAndLoadIframe(wrapper);
            }, 600 + index * 700);
        });

        finishPreviewAnimation(currentOpeningId);
    }

    const bindIframeEvents = () => {
        if (showcaseEventsBound) return;
        showcaseEventsBound = true;

        document.addEventListener("click", async (event) => {
            if (mobileMedia.matches) return;
            const projectShowcase = document.querySelector("div.projectShowcase");
            const iframes = document.querySelector("div.playzone > div.iframes");
            const title = document.querySelector("div.title > p.title");
            const summary = document.querySelector("div.dashboards div.summary");
            const architecture = document.querySelector("div.dashboards .architecture-bg");

            if (!projectShowcase || !iframes) return;

            const isOpen = projectShowcase.classList.contains("active");
            const clickedWrapper = event.target.closest(".iframe-wrapper");
            if (clickedWrapper?.classList.contains("is-turning")) return;
            if (event.isTrusted && clickedWrapper && iframes.contains(clickedWrapper)) {
                recordDesktopPreviewSelection(clickedWrapper, isOpen);
            }

            const clickedActiveWrapper = event.target.closest(".iframe-wrapper.active");
            const clickedTitle = title?.contains(event.target);
            const clickedSummary = summary?.contains(event.target);
            const clickedArchitecture = architecture?.contains(event.target);
            const clickedDashboardControl = event.target.closest(
                ".metric-value, .metric-slot, .metric-label"
            );

            if (
                clickedActiveWrapper ||
                clickedTitle ||
                clickedSummary ||
                clickedArchitecture ||
                clickedDashboardControl
            ) return;

            // Dismissing the preview mid-turn should always leave the card face down.
            if (iframes.querySelector(".portfolio-card.is-turning")) {
                if (!isOpen) {
                    cancelPreviewAnimation();
                    trackDesktopPreview(null);
                } else {
                    closeProjectShowcase();
                }
                return;
            }

            // The portfolio card's glass border is clickable too.
            if (!isOpen) {
                const pickedWrapper = event.target.closest(".iframe-wrapper.is-picked-wrapper");

                // 1. 如果点击的是已经抽出的 picked wrapper，就打开它
                if (pickedWrapper && iframes.contains(pickedWrapper)) {
                    event.stopPropagation();
                    openPickedIframeWrapper(pickedWrapper);
                    return;
                }

                // 2. 如果当前已经有 picked wrapper，但点击的是外部，
                //    就退回普通牌堆状态
                if (iframes.classList.contains("has-picked-wrapper")) {
                    clearPickedIframeWrapper({
                        deactivate: true,
                        clearChecked: true
                    });
                    return;
                }

                // 3. 没有 picked wrapper 时，保持原来的点击牌堆打开全部逻辑
                const mask = event.target.closest(".iframe-mask");

                if (!mask && !clickedWrapper?.classList.contains("portfolio-card")) return;
                if (!iframes.contains(clickedWrapper)) return;

                event.stopPropagation();
                await openProjectShowcase();
                return;
            }

            // 关闭：active 状态下，如果只是处于 picked 模式，点击外部只退出 picked，
            // 不关闭整个 projectShowcase
            if (iframes.classList.contains("has-picked-wrapper")) {
                clearPickedIframeWrapper({
                    deactivate: false,
                    clearChecked: true
                });

                clearIframeHoverProjectList();
                updateDashboardFromFirstWrapper();

                return;
            }

            closeProjectShowcase();
        });
    };

    bindIframeEvents();

    document.addEventListener("keydown", async (event) => {
        if (mobileMedia.matches) return;
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector("div.playzone > div.iframes");
        const backButton = document.querySelector(".project-back-button.is-visible");

        if (!projectShowcase || !iframes) return;

        const isOpen = projectShowcase.classList.contains("active");

        // Escape: close current state / go back
        if (event.key === "Escape") {
            event.preventDefault();
            // Cancel deferred opening even when there is no visible preview yet.
            cancelDefaultAutoOpen();
            clearPickedAutoOpen();

            // 文件1状态：没有 active，但已经选了某个年份，Back button 可见
            // 这时 Esc 等于点击 Back to all projects
            if (!isOpen && backButton) {
                await goBackToAllProjects();
                return;
            }

            // 没打开，但只是 picked 状态
            if (!isOpen) {
                if (iframes.classList.contains("has-picked-wrapper")) {
                    clearPickedIframeWrapper({
                        deactivate: true,
                        clearChecked: true
                    });

                    clearIframeHoverProjectList();
                }

                return;
            }

            // active + picked：退出 picked
            if (iframes.classList.contains("has-picked-wrapper")) {
                clearPickedIframeWrapper({
                    deactivate: false,
                    clearChecked: true
                });

                clearIframeHoverProjectList();
                updateDashboardFromFirstWrapper();

                return;
            }

            // 普通 active：关闭 showcase
            closeProjectShowcase();
            return;
        }

        // Enter / Space: operate focused iframe-wrapper
        if (event.key !== "Enter" && event.key !== " ") return;

        const wrapper = event.target.closest?.(".iframe-wrapper");

        if (!wrapper || wrapper.classList.contains("is-turning")) return;

        event.preventDefault();
        if (event.isTrusted) recordDesktopPreviewSelection(wrapper, isOpen);

        if (!isOpen) {
            if (wrapper.classList.contains("is-picked-wrapper")) {
                openPickedIframeWrapper(wrapper);
            } else {
                await openProjectShowcase();
            }

            return;
        }

        loadIframe(wrapper);
        wrapper.querySelector("iframe")?.classList.add("show");
    });

    /* Unsupervised AI content */
    const applyStackVars = (iframes, maxN = 10) => {
        const items = Array.from(iframes.querySelectorAll(".iframe-wrapper"));
        const total = items.length;

        iframes.classList.toggle("is-single-wrapper", total === 1);
        iframes.style.setProperty("--count", total);

        const start = Math.max(0, total - maxN);
        const visible = items.slice(start);
        const visibleCount = visible.length;

        const u = Math.min(
            window.innerHeight / 100,
            window.innerWidth * 0.625 / 100
        );

        if (visibleCount <= 1) {
            iframes.style.removeProperty("--step-left");

            visible.forEach((el, i) => {
                el.style.setProperty("--index", i);
            });

            items.slice(0, start).forEach((el) => {
                el.style.removeProperty("--index");
            });

            return;
        }

        const availableWidth = iframes.getBoundingClientRect().width;
        const cardWidth = 108 * u;

        const minStep = 1.8 * u;
        const maxStep = 4.5 * u;

        let stepPx = (availableWidth - cardWidth - 6 * u) / (visibleCount - 1);

        // 防止窗口最小化/恢复时拿到 0 或异常宽度
        if (!Number.isFinite(stepPx)) {
            stepPx = minStep;
        }

        stepPx = Math.max(minStep, Math.min(maxStep, stepPx));

        iframes.style.setProperty("--step-left", `${stepPx}px`);

        visible.forEach((el, i) => {
            el.style.setProperty("--index", i);
        });

        items.slice(0, start).forEach((el) => {
            el.style.removeProperty("--index");
        });
    };

    const METRICS_IN_TITLE_QUERY = "(max-aspect-ratio: 2)";

    function syncProjectMetricsPlacement() {
        const isNoWebGPU =
            document.documentElement.classList.contains("no-webgpu") ||
            window.__NO_WEBGPU__ === true;

        if (isNoWebGPU) return;

        const titleBox = document.querySelector("div.title");
        const dashboards = document.querySelector("div.dashboards");
        const metrics = document.querySelector("div.project-metrics");

        if (!titleBox || !dashboards || !metrics) return;

        const shouldMoveToTitle = window.matchMedia(METRICS_IN_TITLE_QUERY).matches;

        if (shouldMoveToTitle) {
            if (metrics.parentElement !== titleBox) {
                titleBox.appendChild(metrics);
            }
        } else {
            if (metrics.parentElement !== dashboards) {
                dashboards.appendChild(metrics);
            }
        }
    }

    let stackResizeRaf = 0;

    function refreshIframeStackVars() {
        syncProjectMetricsPlacement();

        const iframes = document.querySelector(".iframes");
        if (!iframes) return;

        const wrappers = iframes.querySelectorAll(".iframe-wrapper");
        if (!wrappers.length) return;

        applyStackVars(iframes, wrappers.length);
    }

    function scheduleRefreshIframeStackVars() {
        cancelAnimationFrame(stackResizeRaf);

        // 等浏览器恢复布局，尤其是最小化后回来
        stackResizeRaf = requestAnimationFrame(() => {
            stackResizeRaf = requestAnimationFrame(() => {
                refreshIframeStackVars();
            });
        });
    }

    window.addEventListener("resize", scheduleRefreshIframeStackVars);
    initArchitectureLens(document.querySelector(".architecture-bg"));
    window.addEventListener("resize", () => {
        const body = document.querySelector(".architecture-bg-body");

        if (!body?.querySelector("svg")) return;

        requestAnimationFrame(() => {
            fitArchitectureSvg(body);
        });
    });
    syncProjectMetricsPlacement();

    const iframeRotators = createIframeRotators();
    function syncPreviewPlayback() {
        iframeRotators.setActive(!document.hidden && projectShowcase.classList.contains("active"));
    }
    new MutationObserver(syncPreviewPlayback).observe(projectShowcase, {
        attributes: true,
        attributeFilter: ["class"],
    });
    document.addEventListener("visibilitychange", syncPreviewPlayback);
    syncPreviewPlayback();

    function createRippleMapDataURL() {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");

        const width = 512;
        const height = 512;
        const outerRadius = 250;
        const innerRadius = 100;
        const ringWidth = outerRadius - innerRadius;

        canvas.width = width;
        canvas.height = height;

        const cx = width / 2;
        const cy = height / 2;

        ctx.beginPath();
        ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
        ctx.fillStyle = "#7f7f7f";
        ctx.fill();

        const colors = [
            "rgb(255,0,0)",
            "rgb(0,255,0)",
            "rgb(255,0,0)",
            "rgb(0,255,0)"
        ];

        const step = Math.PI * 2 / colors.length;
        let angle = 0;

        for (let i = 0; i < colors.length; i++) {
            const nextColor = colors[(i + 1) % colors.length];

            const r = innerRadius + ringWidth / 2;
            const x1 = cx + Math.cos(angle) * r;
            const y1 = cy + Math.sin(angle) * r;
            const x2 = cx + Math.cos(angle + step) * r;
            const y2 = cy + Math.sin(angle + step) * r;

            const gradient = ctx.createLinearGradient(x1, y1, x2, y2);
            gradient.addColorStop(0, colors[i]);
            gradient.addColorStop(1, nextColor);

            ctx.beginPath();
            ctx.strokeStyle = gradient;
            ctx.lineWidth = ringWidth;
            ctx.arc(cx, cy, r, angle, angle + step);
            ctx.stroke();

            angle += step;
        }

        const g = ctx.createRadialGradient(cx, cy, innerRadius, cx, cy, outerRadius);

        g.addColorStop(0, "rgba(127,127,127,1)");
        g.addColorStop(17 / ringWidth, "rgba(115,115,115,.8)");
        g.addColorStop(25 / ringWidth, "rgba(115,115,115,0.1)");
        g.addColorStop(28 / ringWidth, "rgba(115,115,115,0.1)");
        g.addColorStop(37 / ringWidth, "rgba(115,104,104,.8)");
        g.addColorStop(43 / ringWidth, "rgba(115,104,104,1)");
        g.addColorStop(44 / ringWidth, "rgba(127,127,127,1)");
        g.addColorStop(50 / ringWidth, "rgba(127,127,127,.6)");
        g.addColorStop(54 / ringWidth, "rgba(127,127,127,0)");
        g.addColorStop(61 / ringWidth, "rgba(0,0,0,0)");
        g.addColorStop(67 / ringWidth, "rgba(0,0,0,1)");
        g.addColorStop(78 / ringWidth, "rgba(0,0,0,1)");
        g.addColorStop(88 / ringWidth, "rgba(0,0,0,0)");
        g.addColorStop(100 / ringWidth, "rgba(0,0,0,0)");
        g.addColorStop(108 / ringWidth, "rgba(0,0,0,1)");
        g.addColorStop(117 / ringWidth, "rgba(0,0,0,1)");
        g.addColorStop(136 / ringWidth, "rgba(0,0,0,0)");
        g.addColorStop(1, "rgb(128,128,128)");

        ctx.beginPath();
        ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();

        return canvas.toDataURL();
    }

    function ensureProjectRippleFilter() {
        if (document.querySelector("#project-ripple-filter")) return;

        const dataURL = createRippleMapDataURL();

        document.body.insertAdjacentHTML(
            "afterbegin",
            `
        <svg style="position:absolute;width:0;height:0;overflow:hidden;" aria-hidden="true">
            <defs>
                <filter id="project-ripple-filter" x="-100%" y="-200%" width="300%" height="500%">
                  <feImage
                    id="project-ripple-image"
                    href="${dataURL}"
                    x="0"
                    y="0"
                    width="0"
                    height="0"
                    result="ripple">
                  </feImage>

                  <!-- 扭曲后的文字 -->
                  <feDisplacementMap
                    id="project-ripple-map"
                    in="SourceGraphic"
                    in2="ripple"
                    scale="0"
                    xChannelSelector="G"
                    yChannelSelector="R"
                    color-interpolation-filters="sRGB"
                    result="displaced">
                  </feDisplacementMap>

                  <!-- 只保留 ripple 覆盖区域内的扭曲文字 -->
                  <feComposite
                    in="displaced"
                    in2="ripple"
                    operator="in"
                    result="displacedInsideRipple">
                  </feComposite>

                  <!-- 从原文字里挖掉 ripple 覆盖区域，避免重影 -->
                  <feComposite
                    in="SourceGraphic"
                    in2="ripple"
                    operator="out"
                    result="sourceOutsideRipple">
                  </feComposite>

                  <!-- Add the complementary masks so the feathered edge stays opaque. -->
                  <feComposite
                    in="displacedInsideRipple"
                    in2="sourceOutsideRipple"
                    operator="arithmetic"
                    k2="1"
                    k3="1">
                  </feComposite>
                </filter>
            </defs>
        </svg>
        `
        );
    }

    const PROJECT_RIPPLE_DURATION = 3050;
    const PROJECT_RIPPLE_SKIP_TIME = 50;

    // 颜色圈比白色涟漪边缘稍微慢一点/小一点
    function getYearCssVar(year, varName, fallback = "") {
        // A year can be outside the nine physical slots right now.
        return getYearTheme(year)[varName] || fallback;
    }

    function setShowcaseYear(year) {
        const value = String(year ?? "all");
        if (value === "all") {
            dom.iframes?.removeAttribute("data-year");
        } else {
            dom.iframes?.setAttribute("data-year", value);
        }
        for (const element of [dom.iframes, dom.projectShowcase]) {
            if (!element) continue;
            for (const [name, themeValue] of Object.entries(getYearTheme(value))) {
                element.style.setProperty(name, themeValue);
            }
        }
    }
    let yearColorRippleRaf = 0;
    let yearColorRippleToken = 0;

    function cancelYearColorRipple() {
        yearColorRippleToken++;
        if (yearColorRippleRaf) cancelAnimationFrame(yearColorRippleRaf);
        yearColorRippleRaf = 0;
        dom.projectShowcase?.classList.remove("year-color-rippling");
        for (const property of ["x", "y", "rgb", "alpha", "radius"]) {
            dom.projectShowcase?.style.removeProperty(`--year-ripple-${property}`);
        }
    }

    function triggerYearColorRipple(targetYear, event, onDone) {
        const rippleHost = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");

        if (!rippleHost || !iframes || !targetYear) return;

        yearColorRippleToken++;
        const token = yearColorRippleToken;

        if (yearColorRippleRaf) {
            cancelAnimationFrame(yearColorRippleRaf);
            yearColorRippleRaf = 0;
        }

        const yearRgb = getYearCssVar(targetYear, "--year-rgb", "255 255 255");

        const rippleRect = rippleHost.getBoundingClientRect();

        const clickX = event.clientX - rippleRect.left;
        const clickY = event.clientY - rippleRect.top;

        const distances = [
            Math.hypot(clickX, clickY),
            Math.hypot(rippleRect.width - clickX, clickY),
            Math.hypot(clickX, rippleRect.height - clickY),
            Math.hypot(rippleRect.width - clickX, rippleRect.height - clickY),
        ];

        const maxDistance = Math.max(...distances);
        const finalRadius = maxDistance * 1.1;

        rippleHost.classList.add("year-color-rippling");
        rippleHost.style.setProperty("--year-ripple-x", `${clickX}px`);
        rippleHost.style.setProperty("--year-ripple-y", `${clickY}px`);
        rippleHost.style.setProperty("--year-ripple-rgb", yearRgb);
        rippleHost.style.setProperty("--year-ripple-alpha", "0.2");
        rippleHost.style.setProperty("--year-ripple-radius", "0px");

        const start = performance.now();
        const duration = PROJECT_RIPPLE_DURATION;

        let dataDateApplied = false;
        const DATA_DATE_APPLY_TIME = 800;

        function animate(now) {
            if (token !== yearColorRippleToken) return;

            const t = Math.min(1, Math.max(0, (now - start) / duration));
            const elapsed = now - start;

            if (!dataDateApplied && elapsed >= DATA_DATE_APPLY_TIME) {
                setShowcaseYear(targetYear);
                dataDateApplied = true;
            }

            const skipProgress = Math.min(
                0.35,
                PROJECT_RIPPLE_SKIP_TIME / duration
            );

            const visualT = skipProgress + (1 - skipProgress) * t;

            // 跟你的主涟漪保持类似节奏
            const radius = finalRadius * visualT;

            // 颜色随扩散逐渐透明
            const startAlpha = 0.1;
            const alpha = startAlpha * (1 - t);

            rippleHost.style.setProperty("--year-ripple-radius", `${radius}px`);
            rippleHost.style.setProperty("--year-ripple-alpha", alpha.toFixed(3));

            if (t < 1) {
                yearColorRippleRaf = requestAnimationFrame(animate);
            } else {
                if (!dataDateApplied) {
                    setShowcaseYear(targetYear);
                    dataDateApplied = true;
                }

                setShowcaseYear(targetYear);

                rippleHost.classList.remove("year-color-rippling");

                rippleHost.style.removeProperty("--year-ripple-x");
                rippleHost.style.removeProperty("--year-ripple-y");
                rippleHost.style.removeProperty("--year-ripple-rgb");
                rippleHost.style.removeProperty("--year-ripple-alpha");
                rippleHost.style.removeProperty("--year-ripple-radius");
                if (typeof onDone === "function") {
                    onDone();
                }

                yearColorRippleRaf = 0;
            }
        }

        yearColorRippleRaf = requestAnimationFrame(animate);
    }

    let projectRippleRaf = 0;
    let projectRippleToken = 0;
    let currentRippleTarget = null;

    function triggerProjectListRipple(target, event) {
        if (!target) return;

        ensureProjectRippleFilter();

        const feImage = document.querySelector("#project-ripple-image");
        const displacement = document.querySelector("#project-ripple-map");

        if (!feImage || !displacement) return;

        if (currentRippleTarget && currentRippleTarget !== target) {
            currentRippleTarget.classList.remove("is-rippling");
        }

        currentRippleTarget = target;

        projectRippleToken++;
        const token = projectRippleToken;

        if (projectRippleRaf) {
            cancelAnimationFrame(projectRippleRaf);
            projectRippleRaf = 0;
        }

        target.classList.add("is-rippling");

        const rect = target.getBoundingClientRect();

        const clickX = event.clientX - rect.left;
        const clickY = event.clientY - rect.top;

        const distances = [
            Math.hypot(clickX, clickY),
            Math.hypot(rect.width - clickX, clickY),
            Math.hypot(clickX, rect.height - clickY),
            Math.hypot(rect.width - clickX, rect.height - clickY),
        ];

        const maxDistance = Math.max(...distances);
        const finalSize = maxDistance * 2.4;

        const startScale = 2 * finalSize / 512;

        const start = performance.now();
        const duration = PROJECT_RIPPLE_DURATION;

        function animate(now) {
            if (token !== projectRippleToken) return;

            const t = Math.min(1, Math.max(0, (now - start) / duration));

            // const size = finalSize * t;
            const skipTime = PROJECT_RIPPLE_SKIP_TIME;
            const skipProgress = Math.min(0.35, skipTime / duration);

            const visualT = skipProgress + (1 - skipProgress) * t;
            const size = finalSize * visualT;
            const scale = startScale * (1 - t);

            feImage.setAttribute("x", clickX - size / 2);
            feImage.setAttribute("y", clickY - size / 2);
            feImage.setAttribute("width", Math.max(1, size));
            feImage.setAttribute("height", Math.max(1, size));

            displacement.setAttribute("scale", scale.toFixed(2));

            if (t < 1) {
                projectRippleRaf = requestAnimationFrame(animate);
            } else {
                displacement.setAttribute("scale", "0");
                feImage.setAttribute("width", "0");
                feImage.setAttribute("height", "0");

                if (currentRippleTarget === target) {
                    target.classList.remove("is-rippling");
                    currentRippleTarget = null;
                }

                projectRippleRaf = 0;
            }
        }

        projectRippleRaf = requestAnimationFrame(animate);
    }

    function renderSingleProjectInIframes(project, index = null) {
        const iframes = document.querySelector(".iframes");

        if (!iframes || !project) return null;

        const { name, URLs } = project;

        const safeName = escapeAttr(displayProjectName(name));
        const safeKey = escapeAttr(getProjectDashboardKey(project, index));

        const sanitizedUrls = sanitizeProjectUrls(URLs);
        const firstURL = sanitizedUrls[0] || "about:blank";

        const isMobile = isMobileProjectName(name);
        const iframeClass = isMobile ? "projectShowcase mobile" : "projectShowcase";

        const safeFirstURL = escapeAttr(firstURL);
        const safeUrls = encodeURIComponent(JSON.stringify(sanitizedUrls));

        iframeRotators.clear();
        resetTapePinBeforeIframeUpdate();

        iframes.innerHTML = "";

        iframes.insertAdjacentHTML("beforeend", `
            <div 
                class="iframe-wrapper" 
                data-index="${index ?? ""}"        
                role="button"
                tabindex="0"
                aria-label="Open preview for ${safeName}"
                data-dashboard-key="${safeKey}">
                <iframe
                    class="${iframeClass}"
                    title="${safeName} preview"
                    data-src="${safeFirstURL}"
                    data-urls="${safeUrls}"
                    src="about:blank"
                    frameborder="0"
                    tabindex="-1">
                </iframe>
                <div class="iframe-mask"></div>
            </div>
        `);

        const wrapper = iframes.lastElementChild;
        applyStackVars(iframes, 1);

        return wrapper;
    }

    let currentRenderYear = "all";
    function getProjectYear(project) {
        return String(project?.year || currentRenderYear || "all");
    }

    function recordProjectView(project, source = GALLERY_PROJECT_SOURCE) {
        const year = Number(project?.year);
        const name = project?.name;
        if (window.top !== window || !isTimelineYear(year) || typeof name !== "string" || !name.trim()) return;

        fetch("/ws/analytics/events", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "project", year, name, source }),
            credentials: "same-origin",
            keepalive: true
        }).catch(() => {});
    }

    function setCheckedTimelineYear(year) {
        selectedTimelineYear = isTimelineYear(year) ? String(year) : null;
        const data = mobileMedia.matches ? getData() : null;
        const centeredSlot = data?.ready && data.horizontal ? getCenteredTimelineSlot(data.timelineSlots).slotIndex : null;
        for (const item of li) {
            const checked = item.dataset.year === selectedTimelineYear &&
                (centeredSlot === null || Number(item.dataset.slot) === centeredSlot);
            item.classList.toggle("checked", checked);
            item.setAttribute("aria-pressed", String(checked));
        }
        const outline = centeredSlot !== null && li[centeredSlot]?.classList.contains("checked")
            ? projectBoardOutline(data.modelStates[centeredSlot], data)
            : "";
        if (outline) {
            timelineGlow.setAttribute("viewBox", `0 0 ${data.canvas.clientWidth} ${data.canvas.clientHeight}`);
            timelineGlowPath.setAttribute("d", outline);
        } else {
            timelineGlowPath.removeAttribute("d");
        }
    }

    function setHoveredTimelineYear(year) {
        hoveredTimelineYear = year;
        for (const item of li) {
            item.classList.toggle("is-project-hovered", item.dataset.year === year);
        }
    }

    let timelineCenterRaf = 0;
    let timelineCenterTargetYear = null;
    let timelineCenterDirection = 0;

    function isTimelineYearFront(year) {
        return li.some((item) =>
            item.dataset.year === String(year) && Number(item.style.opacity) >= 0.95
        );
    }

    function requestCenterTimelineYear(year) {
        if (!isTimelineYear(year) || window.__NO_WEBGPU__) return;

        const yearStr = String(year);

        // 如果这个年份已经在正面，就不滚动
        if (isTimelineYearFront(yearStr)) {
            stopCenterTimelineYear();
            return;
        }

        if (timelineCenterTargetYear !== yearStr) {
            clearTimelineScrollQueue({ stopMotion: true });
            timelineCenterDirection = 0;
        }

        timelineCenterTargetYear = yearStr;

        if (!timelineCenterRaf) {
            timelineCenterRaf = requestAnimationFrame(centerTimelineYearStep);
        }
    }

    function stopCenterTimelineYear() {
        const wasCentering = timelineCenterTargetYear !== null;
        timelineCenterTargetYear = null;
        timelineCenterDirection = 0;

        if (timelineCenterRaf) {
            cancelAnimationFrame(timelineCenterRaf);
            timelineCenterRaf = 0;
        }

        if (wasCentering) clearTimelineScrollQueue({ stopMotion: true });
    }

    function centerTimelineYearStep() {
        timelineCenterRaf = 0;

        const year = timelineCenterTargetYear;
        if (!year) return;

        if (window.__NO_WEBGPU__) {
            stopCenterTimelineYear();
            return;
        }

        // 关键：每一帧都重新检查是否已经显示出来
        // 一旦年份已经到正面，就停止继续 queueTimelineScroll
        if (isTimelineYearFront(year)) {
            stopCenterTimelineYear();
            return;
        }

        // Locate by logical year, even if no board currently carries it.
        // Advancing ordinals means scrolling the front boards upward.
        const frontItems = li
            .filter((item) => Number(item.style.opacity) >= 0.95)
            .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        if (!frontItems.length) {
            timelineCenterRaf = requestAnimationFrame(centerTimelineYearStep);
            return;
        }
        const anchor = frontItems[Math.floor(frontItems.length / 2)];
        const yearCount = TIMELINE_CONFIG.endYear - TIMELINE_CONFIG.startYear + 1;
        const difference = Number(year) - yearForOrdinal(Number(anchor.dataset.ordinal));
        const forward = ((difference % yearCount) + yearCount) % yearCount;

        if (!timelineCenterDirection) {
            timelineCenterDirection = forward <= yearCount / 2 ? -1 : 1;
        }

        const steps = timelineCenterDirection < 0 ? forward : yearCount - forward;
        queueTimelineScroll(timelineCenterDirection * Math.min(48, Math.max(8, steps * 8)));

        timelineCenterRaf = requestAnimationFrame(centerTimelineYearStep);
    }

    let projectListClickBound = false;
    let projectListHoverBound = false;
    let lastHoverTimelineYear = null;
    let currentProjects = [];

    function hasProjectDeepLinkParams() {
        const params = new URLSearchParams(window.location.search);

        return (
            params.has(PINNED_YEAR_PARAM) ||
            params.has(PINNED_PROJECT_PARAM)
        );
    }

    function cancelDefaultAutoOpen() {
        iframes.querySelector(".portfolio-card:not(.active)")?.classList.remove("is-auto-preview");
    }

    ["pointerdown", "keydown", "wheel", "touchstart"].forEach((eventName) => {
        document.addEventListener(eventName, cancelDefaultAutoOpen, {
            once: true,
            passive: true,
            capture: true,
        });
    });

    async function showInitialPortfolio() {
        if (hasProjectDeepLinkParams() || pendingPinnedProjectLink) {
            cancelDefaultAutoOpen();
            return;
        }
        const card = iframes.querySelector(".portfolio-card.is-auto-preview:only-child");
        if (!card) return;

        const ready = waitForIframeLoad(card.querySelector("iframe"), 4000);
        loadIframe(card);
        await ready;
        if (!card.isConnected || !card.classList.contains("is-auto-preview") || mobileMedia.matches) return;
        setPortfolioFace(card, true);
    }

    const PINNED_PROJECT_PARAM = "project";
    const PINNED_YEAR_PARAM = "year";

    function getPinnedProjectLinkFromUrl() {
        const params = new URLSearchParams(window.location.search);
        const project = params.get(PINNED_PROJECT_PARAM);
        const year = params.get(PINNED_YEAR_PARAM);

        if (!project) return null;

        return {
            project: project.trim(),
            year: isTimelineYear(year) ? String(Number(year)) : null,
            source: getProjectEntrySource(params, document.referrer),
        };
    }

    let pendingPinnedProjectLink = getPinnedProjectLinkFromUrl();
    let pinnedProjectLinkApplied = false;

    const DEEP_LINK_LOADER_FAILSAFE_MS = 15000;

    let deepLinkLoaderHideRequested = false;
    let deepLinkLoaderRemoveTimer = 0;
    let deepLinkLoaderFailsafeTimer = 0;
    let deepLinkLoaderProgress = 0;

    function hasInitialDeepLinkLoader() {
        return document.documentElement.classList.contains("deep-link-loading");
    }

    function setDeepLinkLoaderProgress(value, label = "") {
        if (!hasInitialDeepLinkLoader()) return;

        const progress = clamp(
            Number(value) || 0,
            deepLinkLoaderProgress,
            1
        );

        deepLinkLoaderProgress = progress;

        const percent = Math.round(progress * 100);

        document.documentElement.style.setProperty(
            "--deep-link-progress",
            progress.toFixed(3)
        );

        const bar = document.querySelector(".deep-link-loader-bar");
        const percentEl = document.querySelector(".deep-link-loader-percent");
        const statusEl = document.querySelector(".deep-link-loader-status-text");

        bar?.setAttribute("aria-valuenow", String(percent));

        if (percentEl) {
            percentEl.textContent = `${percent}%`;
        }

        if (statusEl && label) {
            statusEl.textContent = label;
        }
    }

    function waitForNextPaint(frameCount = 2) {
        return new Promise((resolve) => {
            let remaining = frameCount;

            function step() {
                remaining--;

                if (remaining <= 0) {
                    resolve();
                    return;
                }

                requestAnimationFrame(step);
            }

            requestAnimationFrame(step);
        });
    }

    function waitForIframeLoad(iframe, timeout = 12000) {
        if (!iframe) return Promise.resolve(false);

        return new Promise((resolve) => {
            let settled = false;
            let timer = 0;

            const cleanup = () => {
                clearTimeout(timer);
                iframe.removeEventListener("load", onLoad);
                iframe.removeEventListener("error", onError);
            };

            const done = (loaded) => {
                if (settled) return;

                settled = true;
                cleanup();

                if (loaded) {
                    iframe.dataset.deepLinkLoaded = "true";
                }

                resolve(loaded);
            };

            const onLoad = () => done(true);
            const onError = () => done(false);

            iframe.addEventListener("load", onLoad, { once: true });
            iframe.addEventListener("error", onError, { once: true });

            // 这是兜底，不是正常进度逻辑。
            // 避免目标站点阻塞 iframe / 网络异常时 loader 永远不消失。
            timer = window.setTimeout(() => done(false), timeout);
        });
    }

    function finishInitialDeepLinkLoader() {
        if (!hasInitialDeepLinkLoader()) return;
        if (deepLinkLoaderHideRequested) return;

        deepLinkLoaderHideRequested = true;

        clearTimeout(deepLinkLoaderFailsafeTimer);
        clearTimeout(deepLinkLoaderRemoveTimer);

        setDeepLinkLoaderProgress(1, "Ready");

        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                document.documentElement.classList.add("deep-link-loader-hiding");

                deepLinkLoaderRemoveTimer = window.setTimeout(() => {
                    document.documentElement.classList.remove(
                        "deep-link-loading",
                        "deep-link-loader-hiding"
                    );

                    document.documentElement.style.removeProperty("--deep-link-progress");

                    document.querySelector(".deep-link-loader")?.remove();

                    document.dispatchEvent(
                        new CustomEvent("deep-link-loader-finished")
                    );
                }, 320);
            });
        });
    }

    async function loadDeepLinkTargetIframeAndFinish(wrapper) {
        if (!wrapper) {
            finishInitialDeepLinkLoader();
            return;
        }

        const iframe = wrapper.querySelector("iframe");

        if (!iframe) {
            finishInitialDeepLinkLoader();
            return;
        }

        setDeepLinkLoaderProgress(0.72, "Opening pinned project preview");

        // 注意：必须先监听 load，再设置 src。
        const iframeLoaded = waitForIframeLoad(iframe);

        showAndLoadIframe(wrapper);

        setDeepLinkLoaderProgress(0.84, "Loading preview content");

        const loaded = await iframeLoaded;

        setDeepLinkLoaderProgress(
            loaded ? 0.96 : 0.92,
            loaded ? "Preview loaded" : "Preview delayed; showing page"
        );

        await waitForNextPaint(2);

        finishInitialDeepLinkLoader();
    }

    function scheduleLazyIframeLoads(wrappers, targetWrapper, baseDelay = 700) {
        const remainingWrappers = wrappers.filter(
            (wrapper) => wrapper !== targetWrapper
        );

        if (!remainingWrappers.length) return;

        const start = () => {
            remainingWrappers.forEach((wrapper, index) => {
                window.setTimeout(() => {
                    showAndLoadIframe(wrapper);
                }, baseDelay + index * 700);
            });
        };

        if ("requestIdleCallback" in window) {
            window.requestIdleCallback(start, { timeout: 2500 });
        } else {
            window.setTimeout(start, baseDelay);
        }
    }

    // 防止 project 参数无效 / WebSocket 慢 / 数据没命中时 loading 卡死。
    // 正常情况下不会靠这个时间消失，而是等目标 iframe load。
    if (hasInitialDeepLinkLoader()) {
        setDeepLinkLoaderProgress(0.06, "Preparing shared project");

        deepLinkLoaderFailsafeTimer = window.setTimeout(() => {
            setDeepLinkLoaderProgress(0.98, "Opening page");
            finishInitialDeepLinkLoader();
        }, DEEP_LINK_LOADER_FAILSAFE_MS);
    }

    function getProjectByWrapper(wrapper) {
        if (!wrapper) return null;

        const index = Number(wrapper.dataset.index);
        const project = currentProjects[index];
        if (project && getProjectDashboardKey(project, index) === wrapper.dataset.dashboardKey) return project;
        return currentProjects.find((item, itemIndex) =>
            getProjectDashboardKey(item, itemIndex) === wrapper.dataset.dashboardKey
        ) || null;
    }

    function setPinnedProjectUrl(wrapper, { fromGallery = false } = {}) {
        const project = getProjectByWrapper(wrapper);

        if (!project) return;

        const url = new URL(window.location.href);

        url.searchParams.set(PINNED_YEAR_PARAM, getProjectYear(project));
        url.searchParams.set(PINNED_PROJECT_PARAM, project.name);

        window.history.replaceState(null, "", fromGallery ? tagGalleryProjectUrl(url.href) : url);
    }

    function clearPinnedProjectUrl() {
        const url = new URL(window.location.href);

        const changed =
            url.searchParams.has(PINNED_PROJECT_PARAM) ||
            url.searchParams.has(PINNED_YEAR_PARAM);

        url.searchParams.delete(PINNED_PROJECT_PARAM);
        url.searchParams.delete(PINNED_YEAR_PARAM);

        if (changed) {
            window.history.replaceState(null, "", url);
        }
    }

    function restorePinnedProjectLinkState(projects, year) {
        if (!pendingPinnedProjectLink || pinnedProjectLinkApplied) return false;

        if (
            pendingPinnedProjectLink.year &&
            String(pendingPinnedProjectLink.year) !== String(year)
        ) {
            return false;
        }

        const index = findProjectIndexFromLink(
            projects,
            pendingPinnedProjectLink.project
        );

        if (index < 0) {
            console.warn(
                "Pinned project from URL was not found:",
                pendingPinnedProjectLink.project
            );

            setDeepLinkLoaderProgress(0.98, "Project not found; opening gallery");
            finishInitialDeepLinkLoader();

            return false;
        }

        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");
        const hotzoneList = document.querySelector(".hotzone-list");

        if (!projectShowcase || !iframes) return false;

        const wrapper = iframes.querySelector(
            `.iframe-wrapper[data-index="${index}"]`
        );

        if (!wrapper) return false;

        pinnedProjectLinkApplied = true;
        recordProjectView(projects[index], pendingPinnedProjectLink.source);
        pendingPinnedProjectLink = null;

        // 关键：这是 file1 状态，不是 picked 状态
        iframes.classList.remove("has-picked-wrapper", "is-dealing");
        projectShowcase.classList.add("active");

        const wrappers = Array.from(
            iframes.querySelectorAll(".iframe-wrapper")
        );

        applyStackVars(iframes, wrappers.length);

        wrappers.forEach((item) => {
            item.classList.remove("is-picked-wrapper");
            item.classList.add("active", "effect-ready");
        });

        setDeepLinkLoaderProgress(0.62, "Restoring shared project state");

        // 初始 deep-link 加载时，只先加载目标 iframe。
        // 其它 iframe 等 loader 消失后再慢慢加载，避免首屏同时抢主线程。
        if (hasInitialDeepLinkLoader()) {
            document.addEventListener(
                "deep-link-loader-finished",
                () => {
                    scheduleLazyIframeLoads(wrappers, wrapper, 900);
                },
                { once: true }
            );

            loadDeepLinkTargetIframeAndFinish(wrapper);
        } else {
            showAndLoadIframe(wrapper);
            scheduleLazyIframeLoads(wrappers, wrapper, 250);
        }

        clearIframeHoverProjectList();
        clearProjectListChecked();

        hotzoneList
            ?.querySelector(`li[data-index="${index}"]`)
            ?.classList.add("is-iframe-hover");

        setCheckedTimelineYear(year);

        pinnedDashboardWrapper = wrapper;
        pinnedDashboardWrapper.classList.add("is-dashboard-pinned");

        setDashboardHoverWrapper(pinnedDashboardWrapper);
        setTapePinned(true);
        setPinnedProjectUrl(wrapper);
        trackDesktopPreview(wrapper);

        return true;
    }

    const DEFAULT_DASHBOARD_META = Object.freeze({
        description: "",
        complexity: 0,
        ownership: 0,
        impact: 0,
    });

    let architectureRenderToken = 0;

    function getProjectArchitectureMermaid(project) {
        return (
            project?.architecture?.architectureMermaidPreview ||
            project?.architecture?.mermaidPreview ||
            project?.architecture?.preview?.mermaid ||

            project?.architectureMermaidPreview ||
            project?.mermaidPreview ||

            project?.architecture?.architectureMermaid ||
            project?.architecture?.mermaid ||

            project?.architectureMermaid ||
            project?.mermaid ||
            project?.architecture?.fullArchitectureMermaid ||

            project?.dashboard?.architectureMermaid ||
            project?.dashboard?.mermaid ||

            ""
        );
    }

    function clampNumber(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    function fitArchitectureSvg(body) {
        const svg = body?.querySelector("svg");

        if (!body || !svg) return;

        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

        body.style.setProperty("--architecture-zoom", "1");
        body.style.setProperty("--architecture-font-scale", "1");
    }

    function getArchitectureNodeType(nodeText = "") {
        const text = String(nodeText).toLowerCase();

        if (text.includes("frontend")) return "frontend";
        if (text.includes("backend") || text.includes("api")) return "backend";
        if (
            text.includes("data") ||
            text.includes("mongodb") ||
            text.includes("static assets") ||
            text.includes("spatial") ||
            text.includes("dicom")
        ) return "data";
        if (text.includes("ai")) return "ai";
        if (
            text.includes("webgpu") ||
            text.includes("renderer") ||
            text.includes("3d renderer")
        ) return "renderer";
        if (
            text.includes("external") ||
            text.includes("service") ||
            text.includes("devops")
        ) return "external";
        if (text.includes("output")) return "output";
        if (text.includes("user")) return "user";

        return "";
    }

    function getArchitectureNodeSummary(project, type, nodeText = "") {
        switch (type) {
            case "frontend":
                return project?.architecture?.frontendSummary || project?.frontendSummary || "";
            case "backend":
                return project?.architecture?.backendSummary || project?.backendSummary || "";
            case "data":
                return project?.architecture?.dataSummary || project?.dataSummary || "";
            case "ai":
                return project?.containsAI || project?.architecture?.containsAI
                    ? "AI-related layer used for OCR, LLM, computer vision, or assisted workflow logic."
                    : "";
            case "renderer":
                return project?.containsWebGPU || project?.architecture?.containsWebGPU
                    ? "Graphics/rendering layer for WebGPU, WebGL, 3D visualization, or shader-based browser rendering."
                    : "";
            case "external": {
                const categories =
                    project?.architecture?.externalCategories ||
                    project?.externalCategories ||
                    [];

                return categories.length
                    ? `External integration layer: ${categories.join(", ")}.`
                    : "External service or integration layer.";
            }
            case "output":
                return "Final user-facing project output or rendered experience.";
            case "user":
                return "Primary user or actor interacting with the project.";
            default:
                return "";
        }
    }

    function bindArchitectureSvgInteractions(body, project, meta) {
        const svg = body?.querySelector("svg");
        const summary = document.querySelector(".dashboards .summary");
        const descriptionEl = summary?.querySelector("p.description > span");

        if (!svg || !descriptionEl) return;

        const originalDescription = meta?.description || descriptionEl.textContent || "";

        svg.querySelectorAll(".node").forEach((node) => {
            const nodeText = node.textContent || "";
            const type = getArchitectureNodeType(nodeText);
            const summaryText = getArchitectureNodeSummary(project, type, nodeText);

            node.dataset.architectureType = type;
            node.style.cursor = summaryText ? "pointer" : "default";

            node.addEventListener("pointerover", (event) => {
                if (!summaryText) return;

                if (event.relatedTarget && node.contains(event.relatedTarget)) return;

                descriptionEl.textContent = summaryText;
                svg.classList.add("is-node-hovering");
                node.classList.add("is-architecture-node-hover");
            });

            node.addEventListener("pointerout", (event) => {
                if (event.relatedTarget && node.contains(event.relatedTarget)) return;

                descriptionEl.textContent = originalDescription;
                svg.classList.remove("is-node-hovering");
                node.classList.remove("is-architecture-node-hover");
            });

            node.addEventListener("click", (event) => {
                event.stopPropagation();

                svg.querySelectorAll(".node.is-architecture-node-selected")
                    .forEach((item) => {
                        if (item !== node) {
                            item.classList.remove("is-architecture-node-selected");
                        }
                    });

                node.classList.toggle("is-architecture-node-selected");
            });
        });
    }

    async function renderProjectArchitectureBackground(project) {
        const token = ++architectureRenderToken;
        const architectureHost = document.querySelector("div.dashboards");
        const body = architectureHost?.querySelector(".architecture-bg-body");
        if (!body) return;

        const source = getProjectArchitectureMermaid(project).trim();
        const available = source && project?.architectureAvailable !== false &&
            project?.architecture?.architectureAvailable !== false;

        architectureHost.classList.toggle("has-architecture-bg", Boolean(available));
        if (!available) {
            body.innerHTML = '<div class="architecture-bg-empty"><p>Architecture not available</p></div>';
            return;
        }

        body.replaceChildren();
        try {
            const svg = await renderArchitectureSvg(source);
            if (token !== architectureRenderToken) return;

            body.innerHTML = svg;
            fitArchitectureSvg(body);
            bindArchitectureSvgInteractions(body, project, project?.dashboard);
        } catch (error) {
            if (token !== architectureRenderToken) return;

            console.warn("Failed to render architecture:", error);
            body.innerHTML = '<div class="architecture-bg-empty">Architecture preview unavailable</div>';
        }
    }

    let dashboardUpdateToken = 0;

    function getProjectDashboardKey(project, index) {
        if (!project) return "";

        if (project.id) {
            return String(project.id);
        }

        const year = String(project.year || currentRenderYear || "all");
        const name = String(project.name || `project-${index}`);

        return `${year}::${name}`;
    }

    function normalizeDashboardMeta(meta = {}) {
        return {
            description: String(meta.description || ""),
            complexity: clamp(Number(meta.complexity) || 0, 0, 100),
            ownership: clamp(Number(meta.ownership) || 0, 0, 100),
            impact: clamp(Number(meta.impact) || 0, 0, 100),
        };
    }

    async function getProjectDashboardMeta(project, index) {
        return normalizeDashboardMeta(
            project?.dashboard || DEFAULT_DASHBOARD_META
        );
    }

    function getProjectPrimaryURL(project, wrapper = null) {
        const currentIframeSrc = wrapper
            ?.querySelector("iframe")
            ?.getAttribute("src");

        const urls = Array.isArray(project?.URLs) ? project.URLs : [];
        const [url] = sanitizeProjectUrls([currentIframeSrc, ...urls]);
        return url || "";
    }

    function setMetricValue(metricName, value) {
        const metric = document.querySelector(`.metric-${metricName}`);
        if (!metric) return;

        const percent = clamp(Number(value) || 0, 0, 100);

        metric.style.setProperty("--value", `${percent}%`);

        const valueEl = metric.querySelector(".metric-value");

        if (valueEl) {
            valueEl.textContent = `${Math.round(percent)}%`;
        }
    }

    function renderDashboardProject(project, index, meta, wrapper = null) {
        const summary = document.querySelector(".dashboards .summary");
        if (!summary) return;

        const titleLink = summary.querySelector("div.summary > p.title > a.summary-title-link");
        const descriptionEl = summary.querySelector("div.summary > p.description > span");

        const year = project ? getProjectYear(project) : "";
        const name = displayProjectName(project?.name);
        const href = tagGalleryProjectUrl(getProjectPrimaryURL(project, wrapper));

        if (titleLink) {
            titleLink.textContent = name ? `${year} · ${name}` : "";
            titleLink.onclick = href ? () => recordProjectView(project) : null;
            titleLink.onauxclick = href ? (event) => {
                if (event.button === 1) recordProjectView(project);
            } : null;

            if (href) {
                titleLink.href = href;
                titleLink.removeAttribute("aria-disabled");
                titleLink.tabIndex = 0;
            } else {
                titleLink.href = "#";
                titleLink.setAttribute("aria-disabled", "true");
                titleLink.tabIndex = -1;
            }
        }

        if (descriptionEl) {
            descriptionEl.textContent = meta.description || "";
        }

        setMetricValue("complexity", meta.complexity);
        setMetricValue("ownership", meta.ownership);
        setMetricValue("impact", meta.impact);

        renderProjectArchitectureBackground(project);
    }

    async function updateDashboardByIndex(index, wrapper = null) {
        const token = ++dashboardUpdateToken;
        const projectIndex = Number(index);
        const project = wrapper ? getProjectByWrapper(wrapper) : currentProjects[projectIndex];

        if (!project) {
            renderDashboardProject(null, -1, DEFAULT_DASHBOARD_META);
            return;
        }

        const meta = await getProjectDashboardMeta(project, projectIndex);

        if (token !== dashboardUpdateToken) return;

        renderDashboardProject(project, projectIndex, meta, wrapper);
    }

    function updateDashboardFromWrapper(wrapper) {
        if (!wrapper) return;

        updateDashboardByIndex(wrapper.dataset.index, wrapper);
    }

    function updateDashboardFromFirstWrapper() {
        const wrapper = document.querySelector(
            ".iframes > .iframe-wrapper[data-index]"
        );

        if (!wrapper) {
            dashboardUpdateToken++;
            renderDashboardProject(null, -1, DEFAULT_DASHBOARD_META);
            return;
        }

        updateDashboardFromWrapper(wrapper);
    }

    let iframeWrapperHoverBound = false;
    let pinnedDashboardWrapper = null;

    function clearIframeWrapperHoverState() {
        document
            .querySelectorAll(".iframes > .iframe-wrapper.is-dashboard-hover")
            .forEach((wrapper) => {
                wrapper.classList.remove("is-dashboard-hover");
            });
    }

    function setDashboardHoverWrapper(wrapper) {
        if (!wrapper) return;

        // tape pin 后，不允许普通 hover 切换 dashboard
        if (pinnedDashboardWrapper && pinnedDashboardWrapper !== wrapper) return;

        clearIframeWrapperHoverState();

        wrapper.classList.add("is-dashboard-hover");

        setIframeHoverProjectList(wrapper.dataset.index);
        updateDashboardFromWrapper(wrapper);
    }

    function resetDashboardHoverState() {
        if (pinnedDashboardWrapper) return;

        clearIframeWrapperHoverState();
        clearIframeHoverProjectList();
        updateDashboardFromFirstWrapper();
    }

    function clearPinnedDashboardWrapper() {
        pinnedDashboardWrapper?.classList.remove("is-dashboard-pinned");
        pinnedDashboardWrapper = null;
        setTapePinned(false);
    }

    function resetTapePinBeforeIframeUpdate() {
        clearPickedAutoOpen();

        clearPinnedDashboardWrapper();
        clearPinnedProjectUrl();
        clearIframeWrapperHoverState();
    }

    function clearIframeHoverProjectList() {
        document
            .querySelectorAll(".hotzone-list > li.is-iframe-hover")
            .forEach((el) => el.classList.remove("is-iframe-hover"));
    }

    function shouldHoverAllProjectListItems() {
        const iframes = document.querySelector(".iframes");
        if (!iframes) return false;

        const wrappers = iframes.querySelectorAll(".iframe-wrapper[data-index]");
        const activeWrapper = iframes.querySelector(".iframe-wrapper.active");

        return wrappers.length > 1 && !activeWrapper;
    }

    function setIframeHoverProjectList(index) {
        clearIframeHoverProjectList();

        if (shouldHoverAllProjectListItems()) {
            document
                .querySelectorAll(".hotzone-list > li[data-index]")
                .forEach((el) => el.classList.add("is-iframe-hover"));

            return;
        }

        if (index === undefined || index === null || index === "") return;

        document
            .querySelector(`.hotzone-list > li[data-index="${index}"]`)
            ?.classList.add("is-iframe-hover");
    }

    function clearProjectListChecked() {
        document
            .querySelectorAll(".hotzone-list > li.checked")
            .forEach((el) => el.classList.remove("checked"));
    }

    let iframeModeTransitionTimer = 0;

    function startIframeModeTransition(duration = 420) {
        const iframes = document.querySelector(".iframes");
        if (!iframes) return;

        iframes.classList.add("is-mode-switching");

        clearTimeout(iframeModeTransitionTimer);

        iframeModeTransitionTimer = window.setTimeout(() => {
            iframes.classList.remove("is-mode-switching");
        }, duration);
    }

    let pickedAutoOpenTimer = 0;
    let pickedExpandToken = 0;

    function clearPickedAutoOpen({ cancelAnimation = true } = {}) {
        pickedExpandToken++;
        if (cancelAnimation) cancelPreviewAnimation();

        if (pickedAutoOpenTimer) {
            clearTimeout(pickedAutoOpenTimer);
            pickedAutoOpenTimer = 0;
        }
    }

    function schedulePickedAutoOpen(wrapper, delay = 800) {
        clearPickedAutoOpen();
        const currentOpeningId = openingId;

        pickedAutoOpenTimer = window.setTimeout(() => {
            if (currentOpeningId !== openingId) return;
            pickedAutoOpenTimer = 0;

            const iframes = document.querySelector(".iframes");

            if (!iframes || !wrapper) return;
            if (!wrapper.isConnected) return;
            if (!iframes.contains(wrapper)) return;

            // 年份页面：先打开 picked wrapper
            if (
                iframes.classList.contains("has-picked-wrapper") &&
                wrapper.classList.contains("is-picked-wrapper")
            ) {
                openPickedIframeWrapper(wrapper);
                return;
            }

            // 首页 / 单项目页面：800ms 后直接打开单个 wrapper
            if (!wrapper.classList.contains("active")) {
                openSingleIframeWrapper(wrapper);
            }
        }, delay);
    }

    function openPickedWrapperOnHover(wrapper) {
        if (!wrapper) return;

        clearPickedAutoOpen();
        const currentOpeningId = openingId;

        const open = () => {
            if (currentOpeningId !== openingId) return;
            const iframes = document.querySelector(".iframes");

            if (!iframes) return;
            if (!wrapper.isConnected) return;
            if (!iframes.contains(wrapper)) return;
            if (!wrapper.classList.contains("is-picked-wrapper")) return;

            openPickedIframeWrapper(wrapper);
        };

        wrapper.addEventListener("pointerenter", open, { once: true });

        // 可选：键盘用户仍然可以按 Enter/Space 打开
        wrapper.addEventListener(
            "keydown",
            (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;

                event.preventDefault();
                open();
            },
            { once: true }
        );
    }

    function clearPickedIframeWrapper(options = {}) {
        const { deactivate = false, clearChecked = true, cancelAnimation = true } = options;

        const iframes = document.querySelector(".iframes");
        const projectShowcase = document.querySelector("div.projectShowcase");

        if (!iframes) return;

        clearPickedAutoOpen({ cancelAnimation });

        const hadPickedWrapper = iframes.classList.contains("has-picked-wrapper");

        const shouldRestoreExpandedGallery =
            !deactivate && projectShowcase?.classList.contains("active");

        if (hadPickedWrapper) {
            startIframeModeTransition();
            if (visitPreview?.classList.contains("is-picked-wrapper")) trackDesktopPreview(null);
        }

        iframes.classList.remove("has-picked-wrapper");

        iframes
            .querySelectorAll(".iframe-wrapper.is-picked-wrapper")
            .forEach((wrapper) => {
                wrapper.classList.remove("is-picked-wrapper");

                if (deactivate) {
                    wrapper.classList.remove("active");
                    wrapper.classList.remove("effect-ready");
                    wrapper.querySelector("iframe")?.classList.remove("show");
                }
            });

        if (shouldRestoreExpandedGallery) {
            expandAllIframeWrappers(iframes, { loadAll: true });
        }

        if (clearChecked) {
            clearProjectListChecked();
        }
    }

    function pickExistingIframeWrapper(index) {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");

        if (!projectShowcase || !iframes) return false;

        const wrappers = iframes.querySelectorAll(".iframe-wrapper[data-index]");

        // 只有多张牌时才走 pick 逻辑
        if (wrappers.length <= 1) return false;

        const wrapper = iframes.querySelector(
            `.iframe-wrapper[data-index="${index}"]`
        );

        if (!wrapper) return false;

        const wasOpen = projectShowcase.classList.contains("active");

        // 如果本来是 active 展开状态，不要 deactivate 旧 wrapper
        // 如果本来不是 active，只是在牌堆状态，则清掉旧 picked 的 active/show
        clearPickedIframeWrapper({
            deactivate: !wasOpen,
            clearChecked: false
        });

        startIframeModeTransition();

        iframes.classList.add("has-picked-wrapper");
        wrapper.classList.add("is-picked-wrapper");

        if (wasOpen) {
            projectShowcase.classList.add("active");

            loadIframe(wrapper);

            // 关键：放大/移动前先关掉 blur，避免 backdrop-filter 参与动画
            wrapper.classList.remove("effect-ready");

            wrapper.classList.add("active");
            wrapper.classList.add("is-picked-wrapper");
            wrapper.querySelector("iframe")?.classList.add("show");

            const currentOpeningId = openingId;
            window.setTimeout(() => {
                if (currentOpeningId !== openingId) return;
                if (wrapper.classList.contains("is-picked-wrapper")) {
                    wrapper.classList.add("effect-ready");
                }
            }, 300);
        } else {
            // 当前不是打开状态：只 pick，不 active
            projectShowcase.classList.remove("active");

            wrapper.classList.remove("active");
            wrapper.classList.remove("effect-ready");
            wrapper.querySelector("iframe")?.classList.remove("show");
        }

        return wrapper;
    }

    function openPickedIframeWrapper(wrapper, bubbleSource = null) {
        const projectShowcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");

        if (!projectShowcase || !iframes || !wrapper) return false;
        if (!wrapper.classList.contains("is-picked-wrapper")) return false;

        clearPickedAutoOpen();
        const currentOpeningId = openingId;

        startIframeModeTransition();

        projectShowcase.classList.add("active");
        iframes.classList.add("has-picked-wrapper");

        applyStackVars(iframes, iframes.querySelectorAll(".iframe-wrapper").length);

        wrapper.classList.remove("effect-ready");
        wrapper.classList.add("is-picked-wrapper", "active");

        setDashboardHoverWrapper(wrapper);
        flyProjectBubble(bubbleSource, wrapper);

        waitForWrapperGeometryTransition(wrapper, 500).then(() => {
            if (currentOpeningId !== openingId) return;
            if (!wrapper.isConnected) return;
            if (!wrapper.classList.contains("is-picked-wrapper")) return;
            if (!wrapper.classList.contains("active")) return;

            showAndLoadIframe(wrapper);
            wrapper.classList.add("effect-ready");
        });

        // picked 大卡片先打开，再逐步激活其它 wrapper
        activateOtherWrappersAfterPicked(wrapper, 650);

        return true;
    }

    function escapeAttr(value = "") {
        return String(value)
            .replaceAll("&", "&amp;")
            .replaceAll('"', "&quot;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;");
    }

    function displayProjectName(name = "") {
        return String(name ?? "").replace(/\s*\(mobile\)\s*/gi, " ").trim();
    }

    function renderProjectListItems(projects, year) {
        return projects
            .map((project, index) => {
                const safeName = escapeAttr(displayProjectName(project.name));
                const safeKey = escapeAttr(getProjectDashboardKey(project, index));
                const itemYear = year === "all" ? project.year : year;
                return `
                    <li
                        role="button"
                        tabindex="0"
                        aria-label="Open project: ${safeName}"
                        data-index="${index}"
                        data-year="${escapeAttr(itemYear)}"
                        data-dashboard-key="${safeKey}">
                        <span class="project-label">
                            <span class="project-label-text" data-text="${safeName}">${safeName}</span>
                        </span>
                    </li>
                        `;
            })
            .join("");
    }

    function renderIframeCards(projects) {
        return projects
            .map((project, index) => {
                const { name, URLs } = project;

                const safeName = escapeAttr(displayProjectName(name));

                const sanitizedUrls = sanitizeProjectUrls(URLs);
                const firstURL = sanitizedUrls[0] || "about:blank";

                const isMobile = isMobileProjectName(name);
                const iframeClass = isMobile ? "projectShowcase mobile" : "projectShowcase";

                const safeFirstURL = escapeAttr(firstURL);
                const safeUrls = encodeURIComponent(JSON.stringify(sanitizedUrls));
                const safeKey = escapeAttr(getProjectDashboardKey(project, index));

                return `
                <div
                    class="iframe-wrapper"
                    role="button"
                    tabindex="0"
                    aria-label="Open preview for ${safeName}"
                    data-index="${index}"
                    data-dashboard-key="${safeKey}">
                    <iframe
                        class="${iframeClass}"
                        title="${safeName} preview"
                        data-src="${safeFirstURL}"
                        data-urls="${safeUrls}"
                        src="about:blank"
                        frameborder="0"
                        tabindex="-1">
                    </iframe>
                    <div class="iframe-mask"></div>
                </div>
            `;
            })
            .join("");
    }

    function setTapePinned(isPinned) {
        const tapeButton = document.querySelector(".tape-hitbox");
        const tapeImage = document.querySelector(".tape");
        const tapePicture = tapeImage?.closest("picture");
        const showcase = document.querySelector("div.projectShowcase");

        if (!tapeButton || !tapeImage) return;

        const assets = isPinned ? TAPE_ASSETS.tape_2 : TAPE_ASSETS.tape;

        if (tapePicture) {
            const avifSource = tapePicture.querySelector('source[type="image/avif"]');
            const webpSource = tapePicture.querySelector('source[type="image/webp"]');

            avifSource?.setAttribute("srcset", assets.avif);
            webpSource?.setAttribute("srcset", assets.webp);
        }

        tapeImage.src = assets.png;

        tapeButton.classList.toggle("is-pinned", isPinned);
        tapeImage.classList.toggle("is-pinned", isPinned);
        showcase?.classList.toggle("is-dashboard-pinned", isPinned);
    }

    function bindIframeWrapperHoverToProjectList() {
        if (iframeWrapperHoverBound) return;
        iframeWrapperHoverBound = true;

        const showcase = document.querySelector("div.projectShowcase");
        const iframes = document.querySelector(".iframes");
        const tape = document.querySelector(".tape-hitbox");

        if (!showcase || !iframes) return;

        showcase.addEventListener("pointerover", (event) => {
            if (pinnedDashboardWrapper) return;

            const wrapper = event.target.closest(".iframe-wrapper[data-index]");

            if (!wrapper || !iframes.contains(wrapper)) return;
            if (event.relatedTarget && wrapper.contains(event.relatedTarget)) return;

            setDashboardHoverWrapper(wrapper);
        });

        tape?.addEventListener("pointerdown", (event) => {
            event.stopPropagation();
        });

        tape?.addEventListener("click", (event) => {
            event.stopPropagation();

            const currentWrapper =
                pinnedDashboardWrapper ||
                document.querySelector(".iframes > .iframe-wrapper.is-dashboard-hover") ||
                document.querySelector(".iframes > .iframe-wrapper.active");

            if (!currentWrapper) return;

            if (pinnedDashboardWrapper === currentWrapper) {
                currentWrapper.classList.remove("is-dashboard-pinned");
                pinnedDashboardWrapper = null;
                setTapePinned(false);

                resetDashboardHoverState();
                clearPinnedProjectUrl();

                return;
            }

            pinnedDashboardWrapper = currentWrapper;
            pinnedDashboardWrapper.classList.add("is-dashboard-pinned");

            setDashboardHoverWrapper(pinnedDashboardWrapper);
            setTapePinned(true);
            setPinnedProjectUrl(pinnedDashboardWrapper, { fromGallery: true });
        });

        iframes.addEventListener("pointerleave", (event) => {
            if (pinnedDashboardWrapper) return;

            const next = event.relatedTarget;

            if (next?.closest?.(".tape-hitbox, .tape")) return;
            if (next?.closest?.(".dashboards")) return;

            resetDashboardHoverState();
        });
    }

    function loadIframe(wrapper) {
        const iframe = wrapper?.querySelector("iframe");
        if (!iframe) return;

        const src = sanitizeProjectUrl(iframe.dataset.src);
        if (src === "about:blank" || iframe.getAttribute("src") !== "about:blank") return;

        iframe.src = src;

        let urls = [];

        try {
            urls = JSON.parse(decodeURIComponent(iframe.dataset.urls || "[]"));
        } catch {
            urls = [];
        }

        iframeRotators.attach(iframe, urls, 4000);
    }

    function triggerDealInAnimation(iframes) {
        if (!iframes) return;

        const wrappers = Array.from(
            iframes.querySelectorAll(".iframe-wrapper")
        );

        if (!wrappers.length) return;

        iframes.classList.remove("is-dealing");

        wrappers.forEach((wrapper, index) => {
            const randomX = (Math.random() - 0.5) * 260;
            const startRot = -45 + Math.random() * 90;
            const delay = index * 38 + Math.random() * 45;

            wrapper.style.setProperty("--deal-x", `${randomX.toFixed(1)}px`);
            wrapper.style.setProperty("--deal-start-rot", `${startRot.toFixed(1)}deg`);
            wrapper.style.setProperty("--deal-delay", `${delay.toFixed(0)}ms`);
        });

        // 强制重启动画
        void iframes.offsetWidth;

        let finishedCount = 0;

        wrappers.forEach((wrapper) => {
            wrapper.addEventListener(
                "animationend",
                () => {
                    finishedCount++;

                    if (finishedCount >= wrappers.length) {
                        iframes.classList.remove("is-dealing");
                    }
                },
                { once: true }
            );
        });

        iframes.classList.add("is-dealing");
    }

    const renderProjects = (year, projects) => {
        const hotzoneList = document.querySelector('.hotzone-list');
        const iframes = document.querySelector('.iframes');
        const backButton = document.querySelector(".project-back-button");

        setHoveredTimelineYear(null);
        lastHoverTimelineYear = null;
        stopCenterTimelineYear();

        backButton?.classList.toggle("is-visible", year !== `all`);

        currentProjects = projects;
        currentRenderYear = year;

        if (year != `all`) {
            iframeRotators.clear();
            resetTapePinBeforeIframeUpdate();
            setDeepLinkLoaderProgress(0.50, `Rendering ${year} project cards`);

            hotzoneList.innerHTML = renderProjectListItems(projects, year);
            iframes.innerHTML = renderIframeCards(projects);

            setShowcaseYear(year);
            applyStackVars(iframes, projects.length);

            setDeepLinkLoaderProgress(0.58, "Project cards ready");

            const restoredFromUrl = restorePinnedProjectLinkState(projects, year);

            if (!restoredFromUrl) {
                triggerDealInAnimation(iframes);
                updateDashboardFromFirstWrapper();
            }
        } else {
            if (
                pendingPinnedProjectLink &&
                !pinnedProjectLinkApplied &&
                !pendingPinnedProjectLink.year
            ) {
                const targetIndex = findProjectIndexFromLink(
                    projects,
                    pendingPinnedProjectLink.project
                );

                if (targetIndex >= 0 && isTimelineYear(projects[targetIndex].year)) {
                    pendingPinnedProjectLink.year = String(projects[targetIndex].year);
                    getProjects(pendingPinnedProjectLink.year);
                    return;
                }

                console.warn(
                    "Pinned project from URL was not found:",
                    pendingPinnedProjectLink.project
                );

                pendingPinnedProjectLink = null;
                pinnedProjectLinkApplied = true;

                finishInitialDeepLinkLoader();
            }

            hotzoneList.innerHTML = renderProjectListItems(projects, year);

            resetIframesToDefault();
            updateDashboardFromFirstWrapper();
        }

        if (!projectListClickBound) {
            projectListClickBound = true;

            hotzoneList.addEventListener("keydown", (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;

                const li = event.target.closest("li[role='button']");
                if (!li || !hotzoneList.contains(li)) return;

                event.preventDefault();
                li.click();
            });

            hotzoneList.addEventListener("click", (event) => {
                const li = event.target.closest("li");

                // 点到 hotzone-list 空白区域：不要阻止冒泡
                // 让 document click 逻辑继续执行，从而可以关闭 active iframe-wrapper
                if (!li || !hotzoneList.contains(li)) return;

                // 只有真的点到 li，才阻止冒泡
                // 这样点击项目不会触发关闭
                event.stopPropagation();

                const index = Number(li.dataset.index);
                const project = currentProjects[index];

                if (!project) return;

                const bubbleSource = li.classList.contains("is-thumbnail-preview") &&
                    projectThumbnailPopover?.matches(".project-thumbnail-popover.is-visible") ? projectThumbnailPopover : null;
                recordProjectView(project);
                const targetYear = getProjectYear(project);

                hotzoneList
                    .querySelectorAll("li.checked")
                    .forEach((el) => el.classList.remove("checked"));

                li.classList.add("checked");

                clearPinnedProjectUrl();

                const wasShowcaseOpen =
                    document
                        .querySelector("div.projectShowcase")
                        ?.classList.contains("active");

                const pickedExistingWrapper = pickExistingIframeWrapper(index);

                if (!pickedExistingWrapper) {
                    const renderedWrapper = renderSingleProjectInIframes(project, index);

                    if (renderedWrapper) {
                        trackDesktopPreview(renderedWrapper);
                        enterSingleProjectPreviewState(renderedWrapper);

                        if (bubbleSource) void openSingleIframeWrapper(renderedWrapper, bubbleSource);
                        else schedulePickedAutoOpen(renderedWrapper, 1200);
                    }
                } else {
                    trackDesktopPreview(pickedExistingWrapper);
                    if (bubbleSource && !wasShowcaseOpen) {
                        openPickedIframeWrapper(pickedExistingWrapper, bubbleSource);
                    } else if (bubbleSource) {
                        setDashboardHoverWrapper(pickedExistingWrapper);
                        flyProjectBubble(bubbleSource, pickedExistingWrapper);
                    } else {
                        updateDashboardFromWrapper(pickedExistingWrapper);
                    }
                    if (!wasShowcaseOpen && !bubbleSource) {
                        openPickedWrapperOnHover(pickedExistingWrapper);
                    }
                }

                hideProjectThumbnail();
                setCheckedTimelineYear(targetYear);

                // const showcaseArea = document.querySelector("div.projectShowcase");
                // triggerProjectListRipple(showcaseArea, event);

                // triggerYearColorRipple(targetYear, event);
                const iframeCount = document.querySelectorAll(
                    ".iframes > .iframe-wrapper"
                ).length;

                const shouldPlayRipple = iframeCount <= 1;

                if (shouldPlayRipple) {
                    const showcaseArea = document.querySelector("div.projectShowcase");
                    triggerProjectListRipple(showcaseArea, event);

                    triggerYearColorRipple(targetYear, event);
                }
            });
        }

        if (!projectListHoverBound) {
            projectListHoverBound = true;

            hotzoneList.addEventListener("pointerover", (event) => {
                const projectLi = event.target.closest("li[data-year]");
                if (!projectLi || !hotzoneList.contains(projectLi)) return;

                if (event.relatedTarget && projectLi.contains(event.relatedTarget)) return;

                updateHoveredProject(projectLi);
            });

            hotzoneList.addEventListener("pointerleave", (event) => {
                if (projectThumbnailPopover?.contains(event.relatedTarget)) return;
                resetProjectListHover();
            });
        }

        bindIframeEvents();
        bindIframeWrapperHoverToProjectList();
        syncDesktopVisitPage();
    };

    const statusHost = document.querySelector(".project-data-status");
    const statusText = statusHost.querySelector("[role=status]");
    const retryButton = statusHost.querySelector("button");
    const wsUrl = new URL("/ws", location.href);
    wsUrl.protocol = location.protocol === "https:" ? "wss:" : "ws:";

    const connection = createProjectConnection({
        url: wsUrl.href,
        onProjects(responseYear, projects) {
            setDeepLinkLoaderProgress(0.42, "Project data received");
            // Keep the existing display order within a year.
            const ordered = projects.toReversed().sort((first, second) => Number(second.year) - Number(first.year));
            if (mobileMedia.matches) {
                if (responseYear === "all") {
                    mobileGallery.setProjects(ordered);
                    const link = pendingPinnedProjectLink;
                    if (link) {
                        pendingPinnedProjectLink = null;
                        const candidates = link.year
                            ? ordered.filter((project) => getProjectYear(project) === link.year)
                            : ordered;
                        const index = findProjectIndexFromLink(candidates, link.project);
                        if (index !== -1) {
                            const project = candidates[index];
                            mobileGallery.selectYear(getProjectYear(project));
                            mobileGallery.openProject(project, { source: link.source });
                        }
                        finishInitialDeepLinkLoader();
                    }
                }
                return;
            }
            renderProjects(responseYear, ordered);
            if (isTimelineYear(responseYear)) requestCenterTimelineYear(responseYear);
        },
        onStatus(status, detail) {
            statusHost.hidden = status === "ready";
            retryButton.hidden = status !== "error";
            if (status === "connecting") statusText.textContent = "Connecting to project data…";
            if (status === "loading") {
                if (!mobileMedia.matches) setCheckedTimelineYear(detail);
                statusText.textContent = detail === "all"
                    ? "Loading projects…"
                    : `Loading ${detail} projects…`;
            }
            if (status === "error") {
                if (!mobileMedia.matches) setCheckedTimelineYear(currentRenderYear);
                statusText.textContent = detail;
                finishInitialDeepLinkLoader();
            }
        },
    });

    function getProjects(requestedYear) {
        cancelYearColorRipple();
        const selectedYear = isTimelineYear(requestedYear) ? Number(requestedYear) : "all";
        setDeepLinkLoaderProgress(
            selectedYear === "all" ? 0.22 : 0.28,
            selectedYear === "all" ? "Requesting project list" : `Requesting ${selectedYear} projects`
        );
        connection.request(selectedYear);
    }

    retryButton.addEventListener("click", connection.retry);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        connection.connect();
        scheduleRefreshIframeStackVars();
    });
    window.addEventListener("online", connection.connect);

    mobileGallery = createMobileGallery({
        getTimeline: getData,
        travel: queueMobileTimelineTravel,
        stopTravel: () => clearTimelineScrollQueue({ stopMotion: true }),
        displayName: displayProjectName,
        onSelectYear: setCheckedTimelineYear,
        onOpenProject(project, source) {
            recordProjectView(project, source);
            reportVisitPage(project);
        },
        onCloseProject() {
            clearPinnedProjectUrl();
            if (mobileMedia.matches) reportVisitPage(null);
        },
    });

    function syncGalleryLayout() {
        const mobile = mobileMedia.matches;
        document.documentElement.classList.toggle("mobile-gallery", mobile);
        trackDesktopPreview(null);
        mobileGallery.setActive(mobile);
        if (mobile) {
            cancelPreviewAnimation();
            if (!hasInitialDeepLinkLoader()) reportVisitPage(null);
            stopCenterTimelineYear();
            cancelDefaultAutoOpen();
            getProjects("all");
        } else {
            getProjects(pendingPinnedProjectLink?.year ?? currentRenderYear);
        }
    }

    mobileMedia.addEventListener("change", syncGalleryLayout);
    syncGalleryLayout();
    // The initial card is in the HTML and need not wait for the project WebSocket.
    if (!mobileMedia.matches) {
        applyStackVars(iframes, 1);
        void showInitialPortfolio();
    }

    /* Unsupervised AI content */

    // Bubble
    (() => {
        const TTL_BASE = 4200;         // 基础 TTL
        const TTL_JITTER = 2000;         // 0~2000ms 随机
        const MAX = 7;            // 同屏最多

        const email = "hrjlhy@gmail.com";
        const phone = "+1 (206) 551-4288";

        const MESSAGES = [
            { type: 'text', text: "My name is Jack Hao." },
            { type: 'email', text: email },
            { type: 'phone', text: phone }
        ];

        const bubbles = new Set();
        const states = new Map(); // el -> {x,y,r, t0, ax1.., up, timerId, dieAt, remaining, hover, mx,my}

        let messageIndex = 0;

        function getNextMessage() {
            const msg = MESSAGES[messageIndex % MESSAGES.length];
            messageIndex++;

            return msg;
        }
        function spawnTitleBubble() {
            const frame = document.querySelector("div.mainFrame");
            if (!frame) return;

            if (mobileMedia.matches) {
                const height = document.documentElement.dataset.portraitRotation
                    ? frame.clientHeight : window.innerHeight;
                const radius = Math.min(91, frame.clientWidth / 4, height / 5);
                const padding = radius + 14;
                // Use local coordinates because the mobile page can be rotated as a unit.
                const x = frame.offsetLeft + rnd(padding, frame.clientWidth - padding);
                const y = frame.offsetTop + height * rnd(0.45, 0.54);
                spawnHole(x, y, radius);
                return;
            }

            const rect = frame.getBoundingClientRect();
            const u = parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue("--u")
            ) || 1;

            const padding = 20 * u;

            const minX = rect.left + rect.width * 0.5 + padding;
            const maxX = rect.right - padding;

            const minY = rect.top + padding;
            const maxY = rect.top + rect.height * 0.5 - padding;

            if (maxX <= minX || maxY <= minY) return;

            const x = rnd(minX, maxX);
            const y = rnd(minY, maxY);

            spawnHole(x, y);
        }

        document.addEventListener("title-firework-bubble", spawnTitleBubble);

        function spawnHole(x, y, radius) {
            if (bubbles.size >= MAX) {
                const oldest = bubbles.values().next().value;
                removeHole(oldest);
            }

            const u = parseFloat(
                getComputedStyle(document.documentElement).getPropertyValue("--u")
            ) || Math.min(window.innerHeight / 100, window.innerWidth * 0.625 / 100);

            const r = radius ?? (10 + 5 * Math.random()) * u;

            const msg = getNextMessage();

            const bubble = document.createElement('div');
            bubble.className = 'bubble';
            bubble.style.setProperty('--x', x + 'px');
            bubble.style.setProperty('--y', y + 'px');
            bubble.style.setProperty('--r', r + 'px');

            let lineHTML = '';
            if (msg.type === 'email') {
                lineHTML = `<span>Email: </span><a class="btn" href="mailto:${msg.text}">${msg.text}</a>`;
            } else if (msg.type === 'phone') {
                const tel = msg.text.replace(/[^+\d]/g, '');
                lineHTML = `<span>Phone: </span><a class="btn" href="tel:${tel}">${msg.text}</a>`;
            } else {
                lineHTML = `${escapeHTML(msg.text)}`;
            }
            bubble.innerHTML = `<div class="inner"><p class="line">${lineHTML}</p></div>`;

            document.body.appendChild(bubble);
            bubbles.add(bubble);

            // 随机运动参数
            const now = performance.now();
            const ttl = TTL_BASE + Math.floor(Math.random() * TTL_JITTER);
            const st = {
                x, y, r, u,
                t0: now,
                ax1: rnd(0.5 * u, 1.5 * u),
                ax2: rnd(0.2 * u, 0.8 * u),
                ay1: rnd(0.4 * u, 1.3 * u),
                ay2: rnd(0.2 * u, 0.7 * u),
                fx1: rnd(0.3, 0.7), fx2: rnd(0.9, 1.6),
                fy1: rnd(0.4, 0.9), fy2: rnd(1.0, 1.8),
                p1: rnd(0, Math.PI * 2), p2: rnd(0, Math.PI * 2),
                p3: rnd(0, Math.PI * 2), p4: rnd(0, Math.PI * 2),
                up: rnd(1.5 * u, 3.5 * u),
                hover: false, mx: x, my: y,
                dieAt: now + ttl, remaining: ttl, timerId: null,
                // NEW:
                anchorX: 0, anchorY: 0,
                lastTx: 0, lastTy: 0
            };
            st.timerId = setTimeout(() => removeHole(bubble), ttl);
            states.set(bubble, st);

            requestAnimationFrame(() => bubble.classList.add('show'));

            // 悬停控制：暂停/恢复 TTL + 鼠标跟随
            const onEnter = (ev) => {
                const s = states.get(bubble); if (!s || ev.pointerType === "touch") return;
                s.hover = true;
                s.mx = ev.clientX; s.my = ev.clientY;
                // 暂停 TTL
                const t = performance.now();
                s.remaining = Math.max(0, s.dieAt - t);
                if (s.timerId) { clearTimeout(s.timerId); s.timerId = null; }
            };
            const onMove = (ev) => {
                const s = states.get(bubble); if (!s || !s.hover) return;
                s.mx = ev.clientX; s.my = ev.clientY;
            };
            const onLeave = () => {
                const s = states.get(bubble);
                if (!s?.hover) return;

                s.hover = false;

                // 从当前 hover 停住的位置继续漂浮
                s.anchorX = s.lastTx;
                s.anchorY = s.lastTy;
                s.t0 = performance.now();

                // 恢复 TTL
                if (s.remaining > 0 && !s.timerId) {
                    s.dieAt = performance.now() + s.remaining;
                    s.timerId = setTimeout(() => removeHole(bubble), s.remaining);
                }

                // 关键：鼠标离开后重新启动 RAF，让 bubble 继续飘
                kick();
            };
            bubble.addEventListener('pointerenter', onEnter);
            bubble.addEventListener('pointermove', onMove);
            bubble.addEventListener('pointerleave', onLeave);

            // 清理
            bubble.addEventListener('transitionend', () => {
                if (bubble.classList.contains('hide')) {
                    bubble.remove();
                    bubbles.delete(bubble);
                    const s = states.get(bubble);
                    if (s?.timerId) clearTimeout(s.timerId);
                    states.delete(bubble);
                }
            });

            kick();
        }

        function removeHole(h) {
            h.classList.add('hide');
        }

        // RAF：更新每个泡泡的 --float（translate）
        let raf = 0;
        function kick() { if (!raf) raf = requestAnimationFrame(loop); }
        function loop(now) {
            raf = 0;
            for (const el of bubbles) {
                const s = states.get(el);
                if (!s || el.classList.contains('hide')) continue;

                const t = (now - s.t0) / 1000;

                let tx, ty;
                if (!s.hover) {
                    const jitterX = s.ax1 * Math.sin(s.fx1 * t + s.p1)
                        + s.ax2 * Math.sin(s.fx2 * t + s.p2);
                    const jitterY = s.ay1 * Math.sin(s.fy1 * t + s.p3)
                        + s.ay2 * Math.sin(s.fy2 * t + s.p4);
                    // NEW: 从锚点继续
                    tx = s.anchorX + jitterX;
                    ty = s.anchorY + jitterY - (s.up * t);
                } else {
                    const dx = s.mx - s.x;
                    const dy = s.my - s.y;
                    let bx = dx * 0.05, by = dy * 0.05;             // 你的吸附力度
                    const amp = Math.min(2.2 * s.u, s.r * 0.35);
                    bx += amp * Math.sin(s.fx1 * t + s.p1) * 0.6;
                    by += amp * Math.sin(s.fy1 * t + s.p3) * 0.6;
                    const maxLen = Math.max(0, s.r - s.u);
                    const len = Math.hypot(bx, by) || 1;
                    const k = Math.min(1, maxLen / len);
                    tx = bx * k;
                    ty = by * k;
                }

                // 应用 & 记录当前位置（NEW）
                el.style.setProperty('--float', `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)`);
                s.lastTx = tx;
                s.lastTy = ty;
            }
            if (bubbles.size) kick();
        }

        // utils
        const rnd = (min, max) => Math.random() * (max - min) + min;
        function escapeHTML(s) {
            return s.replace(/[&<>"']/g, c => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            }[c]));
        }
    })();

    // return button
    function resetIframesToDefault() {
        let card = iframes.querySelector(".portfolio-card:only-child");
        if (!card) {
            iframeRotators.clear();
            resetTapePinBeforeIframeUpdate();
            projectShowcase.classList.remove("active");
            iframes.classList.remove("has-picked-wrapper", "is-dealing");
            card = portfolioCardTemplate.cloneNode(true);
            iframes.replaceChildren(card);
        }

        // Late project data must not replace an open or turning portfolio.
        setShowcaseYear("all");
        const index = findDefaultPortfolioProjectIndex(currentProjects);
        card.dataset.index = String(index);
        card.dataset.dashboardKey = getProjectDashboardKey(currentProjects[index], index) || "default::portfolio";
        applyStackVars(iframes, 1);
    }

    async function goBackToAllProjects(event = null) {
        event?.stopPropagation?.();

        const showcaseArea = document.querySelector("div.projectShowcase");

        clearPinnedProjectUrl();

        // 鼠标点击时保留 ripple；键盘 Escape 没有 clientX/clientY，所以跳过 ripple
        if (
            event &&
            Number.isFinite(event.clientX) &&
            Number.isFinite(event.clientY)
        ) {
            triggerProjectListRipple(showcaseArea, event);
        }

        setCheckedTimelineYear(null);

        document.querySelector("div.projectShowcase")?.classList.remove("active");
        trackDesktopPreview(null);

        resetIframesToDefault();

        await getProjects();
    }

    document
        .querySelector(".project-back-button")
        ?.addEventListener("click", goBackToAllProjects);

    /* Unsupervised AI content */

    function updateHoveredProject(li) {
        if (pinnedDashboardWrapper) return;
        const year = li.dataset.year;
        setHoveredTimelineYear(year);
        updateDashboardByIndex(Number(li.dataset.index));
        if (year === lastHoverTimelineYear) return;
        lastHoverTimelineYear = year;
        requestCenterTimelineYear(year);
    }

    function resetProjectListHover() {
        lastHoverTimelineYear = null;
        setHoveredTimelineYear(null);
        stopCenterTimelineYear();
    }

    function initProjectCellBlob() {
        const host = document.querySelector(".projectList");
        const list = host?.querySelector(".hotzone-list");
        const backButton = host?.querySelector(".project-back-button");
        const backHotzone = document.querySelector("div.mainFrame > div.hotzone");

        if (!host || !list) return;
        if (host.querySelector(".project-cell-blob")) return;

        // Wrap li text so the blob can target the actual text area more accurately.
        for (const li of list.querySelectorAll("li")) {
            if (!li.querySelector(".project-label")) {
                const label = document.createElement("span");
                label.className = "project-label";

                while (li.firstChild) {
                    label.appendChild(li.firstChild);
                }

                li.appendChild(label);
            }
        }

        const blob = document.createElement("span");
        blob.className = "project-cell-blob";
        blob.setAttribute("aria-hidden", "true");
        host.prepend(blob);
        projectThumbnailPopover = blob;

        const thumbnail = document.createElement("span");
        thumbnail.className = "project-thumbnail";

        const previewText = document.createElement("span");
        previewText.className = "project-thumbnail-text";
        const previewTitle = document.createElement("span");
        previewTitle.className = "project-thumbnail-title";
        const previewSubtitle = document.createElement("span");
        previewSubtitle.className = "project-thumbnail-subtitle";
        previewText.append(previewTitle);
        blob.append(thumbnail, previewText);

        const config = {
            stiffness: 0.075,
            damping: 0.7,
        };
        const thumbnailMotion = createProjectBubbleMotion();

        const state = {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            vx: 0,
            vy: 0,
            vw: 0,
            vh: 0,
        };

        const target = {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
        };

        let activeLi = null;
        let hoveredLi = null;
        let focusedLi = null;
        let previewProject = null;
        let previewAnchor = null;
        let previousPointerMove = null;
        const noMomentum = { x: 0, y: 0 };
        let thumbnailMomentum = noMomentum;
        let mouseHover = false;
        let initialized = false;
        let springSettled = false;
        let rafId = 0;
        let lastThumbnailFrame = null;
        const viewportGap = 12;
        const thumbnailLimits = { x: 0, y: 0 };
        const desktopPreview = matchMedia("screen and (min-width: 768px) and (hover: hover) and (pointer: fine)");
        const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

        initProjectListEdgeScroll(host, list, blob, desktopPreview);
        blob.addEventListener("wheel", (event) => {
            if (desktopPreview.matches) scrollProjectListWithWheel(event, list);
        }, { passive: false });

        const clamp = (value, min, max) => {
            return Math.min(Math.max(value, min), max);
        };

        function springValue(current, velocity, destination) {
            velocity += (destination - current) * config.stiffness;
            velocity *= config.damping;
            current += velocity;

            return [current, velocity];
        }

        function setSpringTarget(x, y, width, height, snap = false) {
            springSettled = false;
            target.x = x;
            target.y = y;
            target.w = width;
            target.h = height;

            if (!initialized || snap) {
                state.x = x;
                state.y = y;
                state.w = width;
                state.h = height;
                state.vx = state.vy = state.vw = state.vh = 0;
                initialized = true;
                lastThumbnailFrame = null;
                thumbnailMotion.reset();
            }
        }

        function setTargetFromElement(el, shape = "pill") {
            const label = el.querySelector(".project-label");
            const icon = el.querySelector(".project-back-icon");
            const text = label?.querySelector(".project-label-text");
            const rect = (text || label || icon || el).getBoundingClientRect();

            const hostRect = host.getBoundingClientRect();
            const u =
                parseFloat(
                    getComputedStyle(document.documentElement).getPropertyValue("--u")
                ) || 1;

            if (shape === "circle") {
                const size = Math.max(rect.width, rect.height) + 3 * u;

                setSpringTarget(rect.left - hostRect.left + (rect.width - size) / 2,
                    rect.top - hostRect.top + (rect.height - size) / 2, size, size);
            } else {
                const paddingX = 10 * u;
                const paddingY = 7.5 * u;

                setSpringTarget(rect.left - hostRect.left - paddingX, rect.top - hostRect.top - paddingY,
                    rect.width + paddingX * 2, rect.height + paddingY * 2);
            }
        }

        function renderThumbnailPosition() {
            blob.style.left = `${clamp(state.x, viewportGap, thumbnailLimits.x)}px`;
            blob.style.top = `${clamp(state.y, viewportGap, thumbnailLimits.y)}px`;
        }

        function renderThumbnailSpring(now) {
            const elapsed = Math.max(0, now - (lastThumbnailFrame ?? now)) / 1000;
            const settled = thumbnailMotion.advance(state, target, elapsed);
            lastThumbnailFrame = settled ? null : now;
            renderThumbnailPosition();
            return settled;
        }

        function renderListSpring() {
            [state.x, state.vx] = springValue(state.x, state.vx, target.x);
            [state.y, state.vy] = springValue(state.y, state.vy, target.y);
            [state.w, state.vw] = springValue(state.w, state.vw, target.w);
            [state.h, state.vh] = springValue(state.h, state.vh, target.h);

            const speed = Math.hypot(state.vx, state.vy);
            const stretchX = clamp(1 + speed * 0.012, 1, 1.22);
            const squashY = clamp(1 - speed * 0.004, 0.88, 1);

            blob.style.width = `${state.w}px`;
            blob.style.height = `${state.h}px`;
            blob.style.transform = `translate3d(${state.x}px, ${state.y}px, 0) scale(${stretchX}, ${squashY})`;

            const distance =
                Math.abs(target.x - state.x) +
                Math.abs(target.y - state.y) +
                Math.abs(target.w - state.w) +
                Math.abs(target.h - state.h);

            return distance <= 0.35 &&
                Math.abs(state.vx) <= 0.25 && Math.abs(state.vy) <= 0.25 &&
                Math.abs(state.vw) <= 0.25 && Math.abs(state.vh) <= 0.25;
        }

        function renderDroplet() {
            rafId = 0;
            if (blob.classList.contains("project-bubble-flight")) return;

            const trackingPreview = activeLi?.isConnected && activeLi.classList.contains("is-thumbnail-preview");
            if (trackingPreview) {
                // The gallery can move the list without resizing a row.
                const row = activeLi.getBoundingClientRect();
                if (!previewAnchor || previewAnchor.x !== row.x || previewAnchor.y !== row.y ||
                    previewAnchor.width !== row.width || previewAnchor.height !== row.height) {
                    positionThumbnail(activeLi, row);
                }
            }
            if (!springSettled) {
                springSettled = blob.classList.contains("project-thumbnail-popover") ?
                    renderThumbnailSpring(performance.now()) : renderListSpring();
            }
            if (trackingPreview || !springSettled) {
                rafId = requestAnimationFrame(renderDroplet);
            }
        }

        function start() {
            if (!rafId) {
                rafId = requestAnimationFrame(renderDroplet);
            }
        }

        function updateProjectBounds() {
            if (!activeLi?.isConnected) return;
            if (activeLi.classList.contains("is-thumbnail-preview")) positionThumbnail(activeLi);
            else if (!blob.classList.contains("project-thumbnail-popover")) setTargetFromElement(activeLi);
            start();
        }

        const resizeObserver = new ResizeObserver(updateProjectBounds);

        function releaseProject() {
            activeLi?.classList.remove("is-thumbnail-preview");
            resizeObserver.disconnect();
            activeLi = null;
            previewAnchor = null;
        }

        function setThumbnailProject(project) {
            if (project === previewProject) return;
            previewProject = project;
            const name = displayProjectName(project.name);
            blob.dataset.orientation = getProjectThumbnailOrientation(project);
            previewTitle.textContent = name;
            const subtitleText = formatProjectSubtitle(project.subtitleTags);
            if (subtitleText) {
                previewSubtitle.textContent = subtitleText;
                previewText.append(previewSubtitle);
            } else {
                previewSubtitle.remove();
            }
            thumbnail.dataset.thumbnailLabel = name.match(/[\p{L}\p{N}]+/gu)
                ?.slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase() || "";
            thumbnail.replaceChildren();
            thumbnail.classList.remove("has-image");

            const src = getProjectThumbnail(project);
            if (!src) return;
            const image = new Image();
            image.alt = "";
            image.decoding = "async";
            image.addEventListener("load", () => {
                if (image.parentNode === thumbnail) thumbnail.classList.add("has-image");
            }, { once: true });
            image.addEventListener("error", () => image.remove(), { once: true });
            thumbnail.append(image);
            image.src = src;
        }

        function positionThumbnail(li, row = li.getBoundingClientRect()) {
            if (blob.classList.contains("project-bubble-flight")) return;
            const sameProject = previewAnchor !== null;
            previewAnchor = row;
            const bounds = list.getBoundingClientRect();
            if (row.right <= bounds.left || row.left >= bounds.right ||
                row.bottom <= bounds.top || row.top >= bounds.bottom) {
                blob.classList.remove("is-visible");
                return;
            }

            const project = currentProjects[Number(li.dataset.index)];
            if (!project) {
                blob.classList.remove("is-visible");
                return;
            }
            const alreadyInViewport = blob.classList.contains("project-thumbnail-popover");
            const snap = reducedMotion.matches || !alreadyInViewport || Number(getComputedStyle(blob).opacity) <= 0.02;
            if (snap) thumbnailMomentum = noMomentum;
            const previousHeight = alreadyInViewport ? blob.offsetHeight : 0;
            setThumbnailProject(project);
            if (!alreadyInViewport) {
                blob.classList.remove("is-visible");
                blob.classList.add("project-thumbnail-popover");
                blob.removeAttribute("style");
                // Keep the original bubble outside the list's overflow and mask while expanded.
                document.body.append(blob);
            }

            const width = blob.offsetWidth;
            const height = blob.offsetHeight;
            const viewportWidth = document.documentElement.clientWidth;
            const viewportHeight = document.documentElement.clientHeight;
            const title = li.querySelector(".project-label")?.getBoundingClientRect();
            const left = Math.max(bounds.left, title?.left ?? row.left) - 8;
            const top = row.top + (row.height - height) / 2;

            thumbnailLimits.x = Math.max(viewportGap, viewportWidth - width - viewportGap);
            thumbnailLimits.y = Math.max(viewportGap, viewportHeight - height - viewportGap);
            const x = clamp(left + thumbnailMomentum.x, viewportGap, thumbnailLimits.x);
            const y = clamp(top + thumbnailMomentum.y, viewportGap, thumbnailLimits.y);
            if (!snap && sameProject) {
                // Keep the bubble attached to its row if scrolling or layout moves the gallery.
                state.x += x - target.x;
                state.y += y - target.y;
            } else if (!snap) {
                // Preserve the center when switching between portrait and landscape thumbnails.
                state.y += (previousHeight - height) / 2;
                thumbnailMotion.retarget(state, x, y);
                lastThumbnailFrame = performance.now();
            }
            setSpringTarget(x, y, 0, 0, snap);
            renderThumbnailPosition();
            blob.classList.add("is-visible");
        }

        function returnBlobToList() {
            if (!blob.classList.contains("project-thumbnail-popover")) return;
            blob.classList.remove("project-thumbnail-popover", "is-visible");
            blob.removeAttribute("style");
            initialized = false;
            host.prepend(blob);
        }

        function showProjectBlob() {
            if (blob.classList.contains("project-bubble-flight")) return;
            if (!hoveredLi?.isConnected) {
                hoveredLi = null;
                thumbnailMomentum = noMomentum;
            }
            if (!focusedLi?.isConnected) focusedLi = null;
            const li = hoveredLi || focusedLi;
            if (!li) {
                releaseProject();
                previousPointerMove = null;
                blob.classList.remove("is-visible");
                return;
            }

            if (li !== activeLi) {
                releaseProject();
                activeLi = li;
                const label = li.querySelector(".project-label");
                if (label) resizeObserver.observe(label);
            }

            const showThumbnail = desktopPreview.matches && (hoveredLi ? mouseHover : Boolean(focusedLi));
            li.classList.toggle("is-thumbnail-preview", showThumbnail);
            if (!showThumbnail) returnBlobToList();
            updateProjectBounds();
            if (!showThumbnail) blob.classList.add("is-visible");
        }

        const getListItem = (element) => {
            const li = element instanceof Element ? element.closest("li") : null;
            return li && list.contains(li) ? li : null;
        };

        function rememberPointerMove(event) {
            if (!desktopPreview.matches || reducedMotion.matches || event.pointerType === "touch") return;
            previousPointerMove = { x: event.clientX, y: event.clientY, at: event.timeStamp, id: event.pointerId };
        }

        function getPointerMomentum(event) {
            const previous = previousPointerMove;
            if (!previous || previous.id !== event.pointerId) return noMomentum;
            const elapsed = event.timeStamp - previous.at;
            if (elapsed < 0 || elapsed > 120) return noMomentum;

            const x = event.clientX - previous.x;
            const y = event.clientY - previous.y;
            // Project a little of the incoming pointer motion past the row, capped at 8 px.
            const gain = Math.min(12 / Math.max(elapsed, 16), 8 / (Math.hypot(x, y) || 1));
            return { x: x * gain, y: y * gain };
        }

        function hoverProject(li, event) {
            if (!li || li === hoveredLi || blob.classList.contains("project-bubble-flight")) return;
            hoveredLi = li;
            mouseHover = event.pointerType !== "touch";
            thumbnailMomentum = mouseHover ? getPointerMomentum(event) : noMomentum;
            showProjectBlob();
        }

        list.addEventListener("pointerover", (event) => {
            hoverProject(getListItem(event.target), event);
        });
        list.addEventListener("pointermove", rememberPointerMove);

        list.addEventListener("pointerout", (event) => {
            if (getListItem(event.relatedTarget) || blob.contains(event.relatedTarget)) return;
            hoveredLi = null;
            showProjectBlob();
        });

        blob.addEventListener("pointerleave", (event) => {
            if (getListItem(event.relatedTarget) || !blob.matches(".project-thumbnail-popover.is-visible")) return;
            hoveredLi = null;
            showProjectBlob();
            resetProjectListHover();
        });

        blob.addEventListener("pointermove", (event) => {
            if (event.pointerType === "touch" || event.buttons) return;
            // A large preview can cover the next project's label.
            const label = document.elementsFromPoint(event.clientX, event.clientY)
                .find((element) => element.classList.contains("project-label"));
            const li = getListItem(label);
            if (li && li !== hoveredLi) {
                hoverProject(li, event);
                updateHoveredProject(li);
            }
            rememberPointerMove(event);
        });

        blob.addEventListener("click", (event) => {
            event.stopPropagation();
            activeLi?.dispatchEvent(new MouseEvent("click", event));
        });

        list.addEventListener("focusin", (event) => {
            const li = getListItem(event.target);
            if (!li?.matches(":focus-visible")) return;
            focusedLi = li;
            showProjectBlob();
        });

        list.addEventListener("focusout", () => {
            focusedLi = null;
            showProjectBlob();
        });

        hideProjectThumbnail = () => {
            activeLi?.classList.remove("is-thumbnail-preview");
            blob.classList.remove("is-visible");
            if (blob.classList.contains("project-bubble-flight")) hoveredLi = null;
        };

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") hideProjectThumbnail();
        });

        new MutationObserver(() => {
            if (activeLi && !activeLi.isConnected) showProjectBlob();
        }).observe(list, { childList: true });

        desktopPreview.addEventListener("change", showProjectBlob);
        reducedMotion.addEventListener("change", updateProjectBounds);
        list.addEventListener("scroll", updateProjectBounds, { passive: true });
        window.addEventListener("resize", updateProjectBounds);

        function showBackButtonBlob() {
            if (!backButton || blob.classList.contains("project-bubble-flight")) return;

            releaseProject();

            returnBlobToList();
            setTargetFromElement(backButton, "circle");
            blob.classList.add("is-visible");

            start();
        }

        function hideBackButtonBlob() {
            blob.classList.remove("is-visible");

            start();
        }

        backButton?.addEventListener("pointerover", showBackButtonBlob);
        backButton?.addEventListener("pointerleave", hideBackButtonBlob);

        backHotzone?.addEventListener("pointerover", showBackButtonBlob);
        backHotzone?.addEventListener("pointerleave", hideBackButtonBlob);

        backHotzone?.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();

            goBackToAllProjects(event);
        });
    }

    initProjectCellBlob();

    /* Unsupervised AI content */

    // rainbowShadow
    function initRainbowDirection() {
        const list = document.querySelector(".hotzone-list");
        if (!list) return;

        let previousLi = null;
        let previousCenter = null;

        list.addEventListener("pointerover", (event) => {
            const li = event.target.closest("li");
            if (!li || !list.contains(li)) return;

            // 鼠标只是在同一个 li 内部从 span 移动到别的子元素，不重新计算
            if (event.relatedTarget && li.contains(event.relatedTarget)) return;

            const label = li.querySelector(".project-label");
            if (!label) return;

            const rect = li.getBoundingClientRect();
            const currentCenter = {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
            };

            // 第一次 hover，没有上一个元素，就给一个默认方向
            if (!previousCenter || previousLi === li) {
                label.style.setProperty("--rainbow-from", "200% 50%");
                label.style.setProperty("--rainbow-to", "0% 50%");
                previousCenter = currentCenter;
                previousLi = li;
                return;
            }

            const dx = currentCenter.x - previousCenter.x;
            const dy = currentCenter.y - previousCenter.y;

            const sx = Math.sign(dx);
            const sy = Math.sign(dy);

            const travel = 80;

            const fromX = 50 - sx * travel;
            const fromY = 50 - sy * travel;
            const toX = 50 + sx * travel;
            const toY = 50 + sy * travel;

            label.style.setProperty("--rainbow-from", `${fromX}% ${fromY}%`);
            label.style.setProperty("--rainbow-to", `${toX}% ${toY}%`);

            previousCenter = currentCenter;
            previousLi = li;

            // console.log({
            //     dx,
            //     dy,
            //     from: `${fromX}% ${fromY}%`,
            //     to: `${toX}% ${toY}%`,
            // });
        });
    }

    initRainbowDirection();

    // firework
    function animateCaterpillarPath(path, svg, duration = 1250) {
        const len = path.getTotalLength();
        const start = performance.now();

        path.style.strokeDasharray = `0 ${len}`;
        path.style.strokeDashoffset = "0";
        path.style.opacity = "0";

        function easeOutCubic(t) {
            return 1 - Math.pow(1 - t, 3);
        }

        function easeInQuad(t) {
            return t * t;
        }

        function frame(now) {
            const t = Math.min(1, (now - start) / duration);

            let head;
            let tail;

            // 前端：一开始快，后面慢慢变慢
            head = len * easeOutCubic(t);

            // 后端：一开始几乎不动，后面慢慢加速
            tail = len * easeInQuad(t);

            // 防止 tail 超过 head
            tail = Math.min(tail, head);

            const visible = Math.max(0, head - tail);

            path.style.opacity = t < 0.04 ? String(t / 0.04) : "1";
            path.style.strokeDasharray = `${visible} ${len}`;
            path.style.strokeDashoffset = `${-tail}`;

            if (t < 1) {
                requestAnimationFrame(frame);
            } else {
                svg.remove();
            }
        }

        requestAnimationFrame(frame);
    }

    function triggerTitleRainbowFirework(event) {
        const title = event.currentTarget;
        const titleBox = title.parentElement;

        let layer = titleBox.querySelector(".rainbow-firework-layer");

        if (!layer) {
            layer = document.createElement("div");
            layer.className = "rainbow-firework-layer";
            layer.setAttribute("aria-hidden", "true");
            titleBox.appendChild(layer);
        }

        const mobile = mobileMedia.matches;
        const u = mobile ? Math.max(3.6, Math.min(4.7, titleBox.clientWidth / 85)) : (
            parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--u")) ||
            Math.min(window.innerHeight / 100, window.innerWidth * 0.625 / 100)
        );

        const svgW = 36 * u;
        const svgH = 27 * u;

        const startX = svgW / 2;
        const startY = svgH - 2.25 * u;

        // div.title 内部坐标，不再用 viewport 坐标
        const originX = mobile ? title.offsetLeft + title.clientWidth / 2 : titleBox.clientWidth / 2;
        const originY = mobile ? title.offsetTop + title.clientHeight : titleBox.clientHeight - 5 * u;
        // Keep the mobile tips and their sparkles inside the top edge.
        const titleTop = document.documentElement.dataset.portraitRotation ? titleBox.offsetTop : titleBox.getBoundingClientRect().top;
        const maxRise = mobile ? Math.max(0, titleTop + originY - 4 * u) : Infinity;

        const colors = [
            "#ff2d2d",
            "#ff7a00",
            "#ffd400",
            "#39ff14",
            "#00d9ff",
            "#245bff",
            "#8b35ff",
            "#ff3bd5"
        ];

        function hexToRgba(hex, alpha) {
            const value = hex.replace("#", "");

            const r = parseInt(value.slice(0, 2), 16);
            const g = parseInt(value.slice(2, 4), 16);
            const b = parseInt(value.slice(4, 6), 16);

            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }

        function randomColorWithAlpha(colors) {
            const hex = colors[Math.floor(Math.random() * colors.length)];
            const alpha = 0.5 + Math.random() * 0.5; // 0.5 ~ 1

            return hexToRgba(hex, alpha.toFixed(2));
        }

        // 彩虹曲线喷射
        const curveCount = 1 + Math.floor(Math.random() * 2.15);
        const curveEnds = [];

        for (let i = 0; i < curveCount; i++) {
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            const path = document.createElementNS("http://www.w3.org/2000/svg", "path");

            svg.classList.add("rainbow-curve");
            svg.setAttribute("viewBox", `0 0 ${svgW} ${svgH}`);
            svg.style.width = `${svgW}px`;
            svg.style.height = `${svgH}px`;

            const angle = mobile ? -(30 + Math.random() * 120) : -130 + Math.random() * 80;
            const rad = angle * Math.PI / 180;

            // 每条线随机长度
            const length = (12 + Math.random() * 9) * u;
            const rise = Math.min(-Math.sin(rad) * length, maxRise);

            // 终点
            const endX = startX + Math.cos(rad) * length;
            const endY = startY - rise;

            // 控制点：沿发射方向走一段，再加横向偏移制造曲线
            const curveBend = (Math.random() - 0.5) * 10 * u;

            const c1X = startX + Math.cos(rad) * length * 0.28 + curveBend * 0.25;
            const c1Y = startY - rise * 0.28;

            const c2X = startX + Math.cos(rad) * length * 0.72 + curveBend;
            const c2Y = startY - rise * 0.72 + (Math.random() - 0.5) * 4 * u;

            path.setAttribute(
                "d",
                `M ${startX} ${startY} C ${c1X} ${c1Y}, ${c2X} ${c2Y}, ${endX} ${endY}`
            );

            const color = randomColorWithAlpha(colors);

            path.style.setProperty("--c", color);

            svg.style.left = `${originX - startX}px`;
            svg.style.top = `${originY - startY}px`;

            svg.appendChild(path);
            layer.appendChild(svg);

            curveEnds.push({
                x: originX - startX + endX,
                y: originY - startY + endY
            });

            // 每条线略微不同速度，更自然
            animateCaterpillarPath(
                path,
                svg,
                1100 + Math.random() * 350
            );
        }

        // 小彩点烟花：等曲线快到顶端时再出现
        setTimeout(() => {
            const dotCount = 3 + Math.floor(Math.random() * 4.5);

            for (let i = 0; i < dotCount; i++) {
                const dot = document.createElement("span");
                dot.className = "rainbow-dot";

                const color = colors[Math.floor(Math.random() * colors.length)];

                const end = curveEnds[Math.floor(Math.random() * curveEnds.length)];

                dot.style.setProperty("--x", `${end.x + (Math.random() - 0.5) * 6 * u}px`);
                dot.style.setProperty("--y", `${end.y + (Math.random() - 0.5) * 6 * u}px`);
                dot.style.setProperty("--s", `${(mobile ? 0.6 : 0.18) * u}px`);
                dot.style.setProperty("--c", color);

                // 每个星星闪烁节奏不同
                dot.style.setProperty("--duration", `${1300 + Math.random() * 1400}ms`);
                dot.style.setProperty("--delay", `${Math.random() * 260}ms`);
                dot.style.setProperty("--start-scale", `${0.25 + Math.random() * 0.5}`);

                layer.appendChild(dot);

                dot.addEventListener("animationend", () => dot.remove(), { once: true });
            }
        }, 520);
    }
    let titleFireworkClickCount = 0;

    document
        .querySelector("div.title > :is(p.title, span.title)")
        ?.addEventListener("click", (event) => {
            triggerTitleRainbowFirework(event);

            titleFireworkClickCount++;

            if (titleFireworkClickCount % 5 === 0) {
                document.dispatchEvent(new CustomEvent("title-firework-bubble"));
            }
        });

    initPortfolioPrint({
        getCurrentYear: () => mobileMedia.matches ? selectedTimelineYear : currentRenderYear,
        isMobileGallery: () => mobileMedia.matches,
    });

    // Background Reveal
    function initMainFrameVideoReveal() {
        const mainFrame = document.querySelector("div.mainFrame");
        const canvas = document.querySelector(".mainFrame-reveal-canvas");
        const ctx = canvas?.getContext("2d");
        if (!mainFrame || !ctx) return;

        const state = {
            x: 0,
            y: 0,
            inside: false,
            radius: 0,
            targetRadius: 0,
            started: false,
            revealStartTime: null,
        };

        const config = {
            idleDelay: 60000,
            moveThreshold: 10,
            revealDuration: 18000,
            shrinkSpeed: 0.03,
            edgeSoftness: 0,
            fillColor: "#dbe0ea",
            backgroundImageSources: [
                new URL("./resources/bg-mainframe.avif", import.meta.url).href,
                new URL("./resources/bg-mainframe.webp", import.meta.url).href,
                new URL("./resources/bg-mainframe.png", import.meta.url).href,
            ],
        };

        const revealBackgroundImage = new Image();
        let revealBackgroundImageReady = false;

        function loadImageWithFallback(sources, image) {
            let index = 0;

            function tryNext() {
                if (index >= sources.length) {
                    console.warn("No mainFrame background image could be loaded.");
                    return;
                }

                image.onload = () => {
                    revealBackgroundImageReady = true;
                    startRevealLoop();
                };
                image.onerror = () => {
                    console.warn("Failed to load mainFrame background:", sources[index]);

                    index++;
                    tryNext();
                };

                image.src = sources[index];
            }

            tryNext();
        }

        loadImageWithFallback(config.backgroundImageSources, revealBackgroundImage);

        function drawCoverImage(ctx, image, width, height) {
            ctx.drawImage(image, 0, 0, width, height);
        }

        function paintRevealBackground(rect) {
            const width = rect.width;
            const height = rect.height;

            ctx.clearRect(0, 0, width, height);
            ctx.globalCompositeOperation = "source-over";

            if (revealBackgroundImageReady) {
                drawCoverImage(ctx, revealBackgroundImage, width, height);
                return;
            }

            ctx.fillStyle = config.fillColor;
            ctx.fillRect(0, 0, width, height);
        }

        function resizeCanvas() {
            if (mobileMedia.matches) return;
            const { width, height } = mainFrame.getBoundingClientRect();
            if (width <= 0 || height <= 0) return;

            // Limit the full-screen mask to the pixel area of a 4K image.
            const pixelBudget = 3840 * 2160;
            const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(pixelBudget / (width * height)));
            canvas.width = Math.max(1, Math.floor(width * scale));
            canvas.height = Math.max(1, Math.floor(height * scale));
            canvas.style.width = `${width}px`;
            canvas.style.height = `${height}px`;
            ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
            if (state.started) state.targetRadius = getMaxRadius();
            startRevealLoop();
        }

        function getMaxRadius() {
            const rect = mainFrame.getBoundingClientRect();

            const distances = [
                Math.hypot(state.x, state.y),
                Math.hypot(rect.width - state.x, state.y),
                Math.hypot(state.x, rect.height - state.y),
                Math.hypot(rect.width - state.x, rect.height - state.y),
            ];

            return Math.max(...distances) * 1.15;
        }

        function drawIrregularBlob(x, y, radius, time) {
            if (radius <= 0.5) return;

            const points = 96;
            const wobbleA = 0.13;
            const wobbleB = 0.075;
            const wobbleC = 0.045;

            ctx.save();
            ctx.globalCompositeOperation = "destination-out";

            // 让边缘柔和
            ctx.shadowBlur = config.edgeSoftness;
            ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
            ctx.fillStyle = "rgba(0, 0, 0, 1)";

            ctx.beginPath();

            const coords = [];

            for (let i = 0; i < points; i++) {
                const a = (Math.PI * 2 * i) / points;

                const n1 = Math.sin(a * 3.0 + time * 0.0018);
                const n2 = Math.sin(a * 5.0 - time * 0.0012 + 1.7);
                const n3 = Math.sin(a * 9.0 + time * 0.0025 + 0.4);

                const r =
                    radius *
                    (1 +
                        n1 * wobbleA +
                        n2 * wobbleB +
                        n3 * wobbleC);

                coords.push({
                    x: x + Math.cos(a) * r,
                    y: y + Math.sin(a) * r,
                });
            }

            // 用 quadraticCurveTo 让边界变成平滑曲面
            for (let i = 0; i < coords.length; i++) {
                const current = coords[i];
                const next = coords[(i + 1) % coords.length];

                const midX = (current.x + next.x) / 2;
                const midY = (current.y + next.y) / 2;

                if (i === 0) {
                    ctx.moveTo(midX, midY);
                } else {
                    ctx.quadraticCurveTo(current.x, current.y, midX, midY);
                }
            }

            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        let revealRaf = 0;

        function startRevealLoop() {
            if (!revealRaf) {
                revealRaf = requestAnimationFrame(draw);
            }
        }

        function draw(now) {
            revealRaf = 0;
            if (mobileMedia.matches) return;
            paintRevealBackground(mainFrame.getBoundingClientRect());

            let animating;
            if (state.started) {
                state.revealStartTime ??= now;
                const progress = Math.min(1, (now - state.revealStartTime) / config.revealDuration);
                state.radius = state.targetRadius * Math.pow(progress, 3);
                animating = progress < 1;
            } else {
                state.radius *= 1 - config.shrinkSpeed;
                animating = state.radius > 0.5;
                if (!animating) state.radius = 0;
            }

            drawIrregularBlob(state.x, state.y, state.radius, now);
            canvas.classList.add("is-ready");
            if (animating) startRevealLoop();
        }

        let idleTimer = 0;
        const blockedArea = ".iframe-wrapper, ul.timeList > li[data-year]";

        function stopReveal() {
            state.inside = false;
            state.started = false;
            state.revealStartTime = null;
            clearTimeout(idleTimer);
            if (state.radius > 0.5) startRevealLoop();
        }

        let lastRevealMove = -Infinity;
        function onRevealPointerMove(event) {
            if (mobileMedia.matches) return;
            const now = performance.now();
            if (now - lastRevealMove < 100) return;
            lastRevealMove = now;

            const rect = mainFrame.getBoundingClientRect();
            const x = event.clientX - rect.left;
            const y = event.clientY - rect.top;
            if (x < 0 || x > rect.width || y < 0 || y > rect.height ||
                event.target.closest?.(blockedArea)) {
                stopReveal();
                return;
            }
            if (state.inside && Math.hypot(x - state.x, y - state.y) <= config.moveThreshold) return;

            state.inside = true;
            state.x = x;
            state.y = y;
            state.started = false;
            state.revealStartTime = null;
            if (state.radius > 0.5) startRevealLoop();

            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                if (!state.inside) return;

                state.started = true;
                state.targetRadius = getMaxRadius();
                startRevealLoop();
            }, config.idleDelay);
        }

        document.addEventListener("pointermove", onRevealPointerMove, { passive: true });
        document.addEventListener("mouseleave", stopReveal);
        document.addEventListener("mouseover", (event) => {
            if (event.target.closest?.(blockedArea)) stopReveal();
        });

        resizeCanvas();

        const introVideo = document.querySelector(".bg-mainframe-intro-video");

        if (introVideo) {
            const params = new URLSearchParams(window.location.search);

            const hasProjectDeepLink = Boolean(params.get("project")?.trim());

            // Shared project deep link: skip intro video.
            if (hasProjectDeepLink) {
                introVideo.remove();
            } else {
                let introFinished = false;

                const finishIntroVideo = () => {
                    if (introFinished) return;
                    introFinished = true;

                    introVideo.classList.add("is-finished");

                    window.setTimeout(() => {
                        introVideo.remove();
                    }, 300);
                };

                introVideo.addEventListener("ended", finishIntroVideo, { once: true });

                introVideo.addEventListener("error", () => {
                    introVideo.remove();
                }, { once: true });

                // fallback: 2s playback + 0.5s fade + buffer
                window.setTimeout(() => {
                    if (introVideo.isConnected) {
                        finishIntroVideo();
                    }
                }, 1300);
            }
        }

        window.addEventListener("resize", resizeCanvas);
    }

    initMainFrameVideoReveal();
})
