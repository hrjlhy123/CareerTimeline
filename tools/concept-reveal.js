import { createConceptLight } from "./concept-light.js";

const IDLE_MS = 40_000;
const OPEN_MS = 18_000;
const CLOSE_MS = 950;
const RADIUS = 640;
const SIZE = 1536;

// A stable silhouette lets the lip and its projected shadow move as one surface.
// Interpolate between knots at several scales for long fractures and small chips.
function makeContour(random) {
    const bands = [12, 24, 48, 96, 192, 384].map((count) =>
        Array.from({ length: count }, () => (random() - 0.5) * 2.35 / count)
    );
    return Array.from({ length: 384 }, (_, i) => {
        const t = i / 384;
        const angle = t * Math.PI * 2;
        let radius = 1 + 0.055 * Math.sin(3 * angle) + 0.035 * Math.cos(7 * angle + 0.8);
        for (const knots of bands) {
            const pos = t * knots.length;
            const k = Math.floor(pos);
            radius += knots[k] + (knots[(k + 1) % knots.length] - knots[k]) * (pos - k);
        }
        radius = RADIUS * Math.max(0.82, Math.min(1.17, radius));
        return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    });
}

// Bake the shadows once, at a fixed resolution independent of viewport size
// and device pixel ratio. Only the clip and texture transforms change per frame.
function paintAperture(canvas, edge) {
    let seed = 731;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const points = makeContour(random);
    edge.setAttribute("d", "M" + points.map(({ x, y }) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L") + "Z");

    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.translate(SIZE / 2, SIZE / 2);

    function shadow(scale, dx, dy, blur, color) {
        // Cast only the shadow of the surrounding sheet, keeping its solid
        // fill off the canvas. The offset light leaves a deeper upper edge.
        ctx.save();
        ctx.translate(-2 * SIZE, 0);
        ctx.shadowOffsetX = 2 * SIZE + dx;
        ctx.shadowOffsetY = dy;
        ctx.shadowBlur = blur;
        ctx.shadowColor = color;
        ctx.beginPath();
        ctx.rect(-SIZE, -SIZE, 2 * SIZE, 2 * SIZE);
        for (const [i, p] of points.entries()) {
            if (i === 0) ctx.moveTo(p.x * scale, p.y * scale);
            else ctx.lineTo(p.x * scale, p.y * scale);
        }
        ctx.closePath();
        ctx.fill("evenodd");
        ctx.restore();
    }

    // Diffuse penumbra, narrower cast shadow and contact shading at the break.
    shadow(0.79, 18, 38, 74, "rgba(55, 27, 10, .32)");
    shadow(0.76, 18, 38, 13, "rgba(35, 16, 5, .51)");
    shadow(0.96, 4, 12, 38, "rgba(29, 14, 5, .48)");
    shadow(0.98, 0, 3, 9, "rgba(16, 9, 5, .54)");

    // Two facets per segment pick up light differently along the torn edge.
    const inner = points.map(({ x, y }, i) => {
        const scale = 0.97 + Math.sin(i * 0.36) * 0.007 + (random() - 0.5) * 0.025;
        return { x: x * scale, y: y * scale + 4 };
    });
    function facet(a, b, c, light) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = `hsl(32 24% ${light}%)`;
        ctx.fill();
    }
    for (const [i, a] of points.entries()) {
        const j = (i + 1) % points.length;
        const b = points[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const light = (0.42 * dy - 0.91 * dx) / Math.hypot(dx, dy);
        const tone = 48 + light * 23 + random() * 18;
        facet(a, b, inner[i], tone);
        facet(inner[i], b, inner[j], tone - random() * 19);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = `rgba(255, 244, 220, ${0.25 + random() * 0.55})`;
        ctx.lineWidth = 1 + random() * 5;
        ctx.stroke();
        // Small flecks break up long, otherwise smooth facets of the rim.
        for (let k = 0; k < 34; k++) {
            const u = random(), v = random();
            const x = a.x + u * dx + v * (inner[i].x - a.x);
            const y = a.y + u * dy + v * (inner[i].y - a.y);
            ctx.fillStyle = random() < 0.55 ? "#2c160830" : "#fff0d64f";
            ctx.fillRect(x, y, 0.5 + random() * 2, 0.5 + random() * 2);
        }
    }
}

export function initConceptReveal(mobileMedia, root = document) {
    const frame = root.querySelector(".mainFrame");
    const sheet = root.querySelector(".mailboxSlot");
    const mailbox = root.querySelector(".concept-mailbox");
    const edge = root.querySelector("#concept-edge");
    const canvas = root.querySelector(".mainFrame-reveal-canvas");
    const template = root.querySelector(".concept-art");
    const art = (template?.content ?? root).querySelector(".conceptDesign");
    const lightCanvas = root.querySelector(".concept-light");
    const textLight = root.querySelector("#engraved-type feDistantLight");
    if (!frame || !sheet || !edge || !canvas) return;

    const win = root.defaultView;
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
    const blocked = ".iframe-wrapper, ul.timeList > li[data-year]";
    let anchor, origin, renderLight, prepared = false;
    let timer = 0, artTimer = 0, raf = 0, startedAt = 0;
    let lastLight = -Infinity;
    let opening = false, progress = 0, closeFrom = 0;

    function scheduleFrame() {
        if (!raf) raf = win.requestAnimationFrame(draw);
    }

    function prepareArt() {
        // Apply the parchment's original alpha to the entire opening, including
        // its shadows. Otherwise the layers fill the torn margins back in.
        if (!art?.naturalWidth) return;
        sheet.style.maskImage = `url("${art.currentSrc}")`;
        renderLight = null;
        if (lightCanvas) {
            try {
                renderLight = createConceptLight(lightCanvas, art);
            } catch (error) {
                console.warn("Using the unlit concept drawing", error);
            }
        }
    }

    function draw(now) {
        raf = 0;
        const duration = opening ? OPEN_MS : CLOSE_MS;
        const t = reduced.matches ? 1 : Math.max(0, Math.min(1, (now - startedAt) / duration));
        progress = opening ? t : closeFrom * (1 - t) ** 2;
        if (mobileMedia.matches || (!opening && !progress)) {
            sheet.classList.remove("is-revealing", "is-readable");
            frame.style.removeProperty("--gallery-foreground-opacity");
            progress = 0;
            return;
        }

        const { width, height } = frame.getBoundingClientRect();
        const x = origin.x * width;
        const y = origin.y * height;
        const reach = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
        const ease = progress * (0.45 + 0.55 * progress * (3 - 2 * progress));
        const scale = reach * 1.5 * ease / RADIUS;
        // Use the same progress in both directions so an interrupted reveal
        // restores the gallery from its current opacity. Keep 10% visible.
        const opacity = 0.1 + 0.9 * (1 - progress) ** 2;
        frame.style.setProperty("--gallery-foreground-opacity", opacity.toFixed(4));
        edge.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
        canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale}) translate(-50%, -50%)`;
        // Fade the remaining cast shadow only once the rim clears the page.
        canvas.style.opacity = String(Math.min(1, (1 - ease) * 5));
        if (renderLight === undefined) prepareArt();
        // The shadow follows every frame. The slower-moving light needs only
        // 30 updates per second, and stays in place while the aperture closes.
        const readable = ease >= 0.87;
        if (opening && (now - lastLight >= 1000 / 30 || t === 1)) {
            const lampX = 0.13 + ease * 0.72;
            const lampY = 0.07 + 0.14 * Math.sin(Math.PI * ease);
            renderLight?.(lampX, lampY);
            if (readable && textLight) {
                const angle = Math.atan2(lampY - 0.62, (lampX - 0.57) * 1.78);
                textLight.setAttribute("azimuth", String(360 + angle * 180 / Math.PI));
            }
            lastLight = now;
        }
        sheet.classList.add("is-revealing");
        sheet.classList.toggle("is-readable", readable);
        if (t < 1) scheduleFrame();
    }

    function reset() {
        win.clearTimeout(timer);
        win.clearTimeout(artTimer);
        anchor = null;
        if (!opening) return;
        opening = false;
        closeFrom = progress;
        startedAt = win.performance.now();
        scheduleFrame();
    }

    const activeContact = () => root.activeElement?.closest(".contact-surface input") ||
        root.querySelector(".contact-surface.is-busy");
    const protectsContact = event => opening &&
        (event.target.closest?.(".concept-mailbox, .contact-surface") || activeContact());

    function onActivity(event) {
        // Pointerdown outside the field runs before blur can start submission.
        if (!protectsContact(event)) reset();
    }

    function approachingMailbox(x, y) {
        if (!mailbox) return false;
        const { left, right, top, bottom } = mailbox.getBoundingClientRect();
        if (right <= left) return false;
        const distance = (px, py) => Math.hypot(
            Math.max(left - px, 0, px - right),
            Math.max(top - py, 0, py - bottom)
        );
        const remaining = distance(x, y);
        return remaining === 0 || remaining < distance(anchor.x, anchor.y);
    }

    function onMove(event) {
        if (mobileMedia.matches) return;
        const { clientX, clientY } = event;
        if (anchor && Math.hypot(clientX - anchor.x, clientY - anchor.y) <= 10) return;
        if (protectsContact(event) || (opening && approachingMailbox(clientX, clientY))) {
            // Compare each meaningful step with the last one, so a reversal
            // still dismisses the drawing even after a long approach.
            anchor = { x: clientX, y: clientY };
            return;
        }
        reset();
        if (event.target.closest?.(blocked)) return;
        const rect = frame.getBoundingClientRect();
        const x = (clientX - rect.left) / rect.width;
        const y = (clientY - rect.top) / rect.height;
        if (x < 0 || x > 1 || y < 0 || y > 1) return;
        anchor = { x: clientX, y: clientY };
        // Leave the large drawing out of initial navigation, including on
        // mobile. Give it a head start only during a real desktop idle period.
        if (template?.isConnected) {
            artTimer = win.setTimeout(() => template.replaceWith(template.content), IDLE_MS - 15_000);
        }
        timer = win.setTimeout(() => {
            if (!anchor || mobileMedia.matches || root.hidden || activeContact()) return reset();
            if (!prepared) {
                paintAperture(canvas, edge);
                prepared = true;
            }
            origin = { x, y };
            opening = true;
            startedAt = win.performance.now();
            scheduleFrame();
        }, IDLE_MS);
    }

    art?.addEventListener("load", () => {
        if (opening) scheduleFrame();
    }, { once: true });
    root.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("mouseleave", onActivity);
    root.addEventListener("mouseover", (event) => {
        if (!opening && event.target.closest?.(blocked)) reset();
    });
    root.addEventListener("visibilitychange", onActivity);
    root.addEventListener("pointerdown", onActivity, { passive: true });
    root.addEventListener("wheel", onActivity, { passive: true });
    root.addEventListener("keydown", (event) => {
        if (opening && event.key === "Escape") {
            if (event.target.closest?.(".contact-surface input")) return;
            event.stopPropagation();
            if (!activeContact()) reset();
            return;
        }
        if (opening && (event.key === "Tab" || event.key === "Shift")) return;
        onActivity(event);
    }, true);
    // Clicks on the transparent surface dismiss the drawing, not the active preview.
    frame.addEventListener("click", (event) => {
        if (event.target === frame && (opening || progress)) event.stopPropagation();
    });
    mobileMedia.addEventListener("change", reset);
    win.addEventListener("resize", () => {
        if (opening || progress) scheduleFrame();
    });
}
