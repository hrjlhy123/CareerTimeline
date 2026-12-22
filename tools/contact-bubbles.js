import { createBubbleWorld } from "./bubble-motion.js";
import { applyBubbleFilm } from "./bubble-film.js";
import { mergeContactInvites } from "./contact-invites.js";
import { beginFusion, FUSION_RATE } from "./bubble-fusion.js";

const MAX_STATIC_INVITES = 4;
const DRIFT_STEP = 1 / 30;

// Title messages expire even with reduced motion, when the simulation sleeps.
function startTitleLifetime(body, dismiss) {
    const { element } = body;
    let remaining = 4200 + Math.random() * 2000;
    let timer, started, released = false;
    function sync() {
        if (released) return;
        const held = document.hidden || body.hover || element.matches(":focus-within, .is-busy");
        if (held && timer) {
            clearTimeout(timer);
            timer = 0;
            remaining = Math.max(0, remaining - (performance.now() - started));
        } else if (!held && !timer) {
            started = performance.now();
            timer = setTimeout(() => dismiss(element), remaining);
        }
    }
    element.addEventListener("pointerenter", sync);
    element.addEventListener("pointerleave", sync);
    element.addEventListener("focusin", sync);
    element.addEventListener("focusout", () => queueMicrotask(sync));
    element.addEventListener("contact-error", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
        released = true;
        document.removeEventListener("visibilitychange", sync);
        clearTimeout(timer);
    };
}

// Keep translation on its own property so a squeeze can follow the impact
// normal without rotating the lettering or interrupting the flight.
function squeeze({ body, angle, strain }) {
    const shape = (amount, offset) => ({
        offset,
        transform: `rotate(${angle}rad) scale(${1 - amount},${1 + amount * 0.65}) rotate(${-angle}rad)`,
    });
    body.element.animate([shape(0, 0), shape(strain, 0.2), shape(-strain * 0.23, 0.56),
        shape(0, 1)], { duration: 360, easing: "ease-out", composite: "add" });
}

function revealInvite({ body, absorbed }, animate) {
    const bubble = body.element;
    bubble.style.setProperty("--diameter", body.diameter.toFixed(1) + "px");
    bubble.dataset.layer = body.layer;
    if (!mergeContactInvites(bubble, absorbed.element)) return;
    body.mergePriority = bubble.dataset.invite.length;
    const complete = bubble.dataset.invite === "ABC";
    if (complete) applyBubbleFilm(bubble);
    if (!animate) return;
    if (complete) {
        bubble.style.setProperty("--fusion-rate", FUSION_RATE);
        bubble.classList.add("is-prism-arrival");
        setTimeout(() => bubble.classList.remove("is-prism-arrival"), 1800 / FUSION_RATE);
    }
    const reveal = [
        { opacity: 0, translate: "0 0.35em", scale: ".92" },
        { opacity: 1, translate: "0 -0.04em", scale: "1.045", offset: 0.62 },
        { opacity: 1, translate: "0 0", scale: "1" },
    ];
    const timing = { duration: (complete ? 620 : 460) / FUSION_RATE, easing: "ease-out", fill: "backwards" };
    bubble.querySelector(".line").animate(reveal, { ...timing, delay: 120 / FUSION_RATE });
    bubble.querySelector("button").animate(reveal, { ...timing, delay: 230 / FUSION_RATE });
}

export function createContactBubbles(dock, mobileMedia, burst, world = createBubbleWorld()) {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const fusions = new Map();
    let frame = 0, last = 0, nextDrift = 0;

    function position({ element, x, y, diameter, depth, depthScale }) {
        element.style.translate = `${(x - diameter / 2).toFixed(2)}px ${(y - diameter / 2).toFixed(2)}px`;
        // Perspective belongs to scale, leaving transform free for impact and merge.
        element.style.setProperty("--depth-scale", depthScale.toFixed(4));
        const blur = Math.max(0, Math.round((0.1 + depth * 0.7) * 4) / 4);
        element.style.setProperty("--depth-blur", blur + "px");
        element.style.setProperty("--depth-order", Math.round(60 - depth * 20));
    }

    function finishFusions() {
        for (const advance of fusions.values()) advance(Infinity);
        fusions.clear();
    }

    function layout() {
        finishFusions();
        if (reduced.matches) {
            // Static invitations never merge or age out. Recycle the oldest
            // ones, including on a live switch to reduced motion.
            const parked = world.bodies.filter(b => !b.isTitle);
            let excess = parked.length - MAX_STATIC_INVITES;
            for (const body of parked) {
                if (excess <= 0) break;
                if (body.editing || body.element.matches(":focus-within, :active, .is-busy")) continue;
                world.remove(body);
                body.element.remove();
                excess--;
            }
        }
        const style = getComputedStyle(dock);
        world.resize({
            width: dock.clientWidth, height: dock.clientHeight,
            // The dock is inset inside mobile previews. Use the page's logical
            // width for the cap, including when the gallery rotates as a unit.
            pageWidth: document.body.clientWidth,
            top: parseFloat(style.paddingTop), right: parseFloat(style.paddingRight),
            mobile: mobileMedia.matches,
        });
        dock.classList.toggle("is-floating", !reduced.matches);
        let titleOrder = 0;
        for (const b of world.bodies) {
            b.element.style.setProperty("--diameter", b.diameter.toFixed(1) + "px");
            b.element.dataset.layer = b.layer;
            b.element.classList.remove("is-stacked");
            if (reduced.matches && !b.isTitle) b.element.style.removeProperty("translate");
            else position(b);
            // Static messages cannot drift apart, so keep the newest link reachable.
            if (reduced.matches && b.isTitle) b.element.style.setProperty("--depth-order", ++titleOrder);
        }
        if (reduced.matches) stack();
    }

    // Static, keyboard-accessible pile for visitors who prefer reduced motion.
    function stack() {
        const parked = [...dock.querySelectorAll(".timed-invite:not([inert])")];
        if (!parked.length) return;
        dock.style.setProperty("--stack-depth", Math.max(1, parked.length - 1));
        dock.style.setProperty("--lead-size", parked[0].style.getPropertyValue("--diameter"));
        parked.forEach((bubble, index) => {
            bubble.classList.toggle("is-stacked", index > 0);
            bubble.style.setProperty("--order", index);
            bubble.style.setProperty("--stagger", index % 2 ? "34px" : "14px");
        });
    }

    function tick(now) {
        frame = 0;
        if (now < nextDrift) {
            frame = requestAnimationFrame(tick);
            return;
        }
        for (const b of world.bodies) {
            b.held = fusions.has(b) || b.editing || b.hover || b.element.matches(":focus-within, :active, .is-busy");
        }
        // Only slow down settled motion. Use wall time so drift, merge
        // countdowns and burst checks keep the same pace on any display.
        const drifting = !fusions.size && world.bodies.every(b => !b.rising && !b.isTitle && b.cooldown <= 0);
        const events = world.step(Math.min((now - last) / 1000, 0.12), drifting ? DRIFT_STEP : 1 / 60);
        nextDrift = drifting && !events.length ? Math.max(nextDrift + DRIFT_STEP * 1000, now + 16) : 0;
        last = now;
        for (const event of events) {
            const el = event.body.element;
            if (event.type === "burst") burst(el);
            if (event.type === "bounce") squeeze(event);
            if (event.type === "merge") {
                const advance = beginFusion(event, animate => {
                    revealInvite(event, animate);
                    position(event.body);
                });
                fusions.set(event.body, time => advance(time - now));
                event.body.held = true;
            }
        }
        for (const [body, advance] of fusions) if (advance(now)) fusions.delete(body);
        for (const b of world.bodies) if (!b.held) position(b);
        if (world.bodies.length) frame = requestAnimationFrame(tick);
    }

    function wake() {
        cancelAnimationFrame(frame);
        if (!world.bodies.length || document.hidden) return;
        layout();
        if (reduced.matches) return;
        last = performance.now();
        nextDrift = 0;
        frame = requestAnimationFrame(tick);
    }

    const observer = new ResizeObserver(() => {
        if (world.bodies.length) layout();
    });
    observer.observe(dock);
    document.addEventListener("visibilitychange", wake);
    reduced.addEventListener("change", wake);
    mobileMedia.addEventListener("change", wake);

    function add(element, origin) {
        if (origin) {
            const titles = world.bodies.filter(b => b.isTitle);
            if (titles.length >= 7) {
                const oldest = titles.find(b => !b.editing && !b.element.matches(":focus-within, .is-busy"));
                if (!oldest) return;
                dismiss(oldest.element);
            }
        }
        const editor = dock.querySelector(".is-editing");
        if (editor) editor.after(element);
        else dock.prepend(element);
        if (!world.bodies.length) layout();
        const b = world.add(element, origin);
        applyBubbleFilm(element);
        element.addEventListener("pointerenter", e => { b.hover = e.pointerType === "mouse"; });
        element.addEventListener("pointerleave", () => { b.hover = false; });
        if (b.isTitle) b.cancelLifetime = startTitleLifetime(b, dismiss);
        wake();
    }

    function edit(element, editing) {
        const b = world.bodies.find(body => body.element === element);
        if (!b) return;
        world.setEditing(b, editing);
        if (element.classList.contains("is-stacked")) dock.prepend(element);
        layout();
    }

    function dismiss(element) {
        const b = world.bodies.find(body => body.element === element);
        if (!b) return;
        b.cancelLifetime?.();
        world.remove(b);
        burst(element);
        if (reduced.matches) stack();
    }

    function clear() {
        cancelAnimationFrame(frame);
        finishFusions();
        for (const b of world.bodies) b.cancelLifetime?.();
        world.bodies.length = 0;
    }

    function stop() {
        clear();
        observer.disconnect();
        document.removeEventListener("visibilitychange", wake);
        reduced.removeEventListener("change", wake);
        mobileMedia.removeEventListener("change", wake);
    }

    return { add, edit, dismiss, clear, stop };
}
