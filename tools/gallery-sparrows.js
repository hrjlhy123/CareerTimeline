import { isTimelineYear } from "./timeline-years.js";

const PLAYER = "https://sparrows.hrjlhy.com/v1/player.js";
// Allow the longest turn and flight to finish before releasing the SVG atlas.
const EXIT_GRACE_MS = 4500;

// Coordinates are relative to the whole frame so birds can leave through
// its outer edges. Only the landing areas are confined to the right side.
const habitats = [
    { name: "ground", fieldSpan: 13.5, shapes: [
        { kind: "ground", x0: 0.61, x1: 0.95, y0: 0.39, y1: 0.82 },
    ] },
    { name: "perspective", fieldSpan: 12, shapes: [
        { kind: "perspective", x0: 0.61, x1: 0.95, y0: 0.42, y1: 0.84 },
    ] },
    { name: "perch", fieldSpan: 18, shapes: [
        { kind: "wall", x0: 0.53, x1: 0.99, y0: 0.25, y1: 0.88 },
        { kind: "line", selector: ".sparrow-perch" },
    ] },
];

function mapFor(habitat, empty = false) {
    return {
        settings: {
            birdCount: 6, fieldSpan: habitat.fieldSpan, groundAngle: 20,
            shadows: true, depthOfField: true, aperture: 8, blurLimit: 4, showRanges: false,
        },
        shapes: empty ? [] : habitat.shapes,
    };
}

export function initGallerySparrows({ projectShowcase, iframes, mobileMedia, narrowMedia, getYear }) {
    const frame = projectShowcase.closest(".mainFrame");
    const concept = frame.querySelector(".mailboxSlot");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const perch = document.createElement("span");
    perch.className = "sparrow-perch";
    perch.setAttribute("aria-hidden", "true");

    let session = null;
    let requested = null;
    let exitTimer;

    function positionPerch() {
        if (!perch.isConnected) return;
        // Include the rotated corners and all staggered cards in the gap.
        const left = frame.getBoundingClientRect().left;
        let right = left;
        for (const card of iframes.children) {
            right = Math.max(right, card.getBoundingClientRect().right);
        }
        perch.style.setProperty("--deck-right", `${right - left}px`);
    }

    function dispose() {
        clearTimeout(exitTimer);
        perch.remove();
        session?.player?.remove();
        session = null;
    }

    function show() {
        clearTimeout(exitTimer);
        const { player } = session;
        session.habitat = requested;
        if (requested.name === "perch") {
            player.before(perch);
            positionPerch();
        } else perch.remove();
        player.dataset.habitat = requested.name;
        player.setMap(mapFor(requested));
    }

    function depart() {
        if (!session?.habitat) return;
        const { player, habitat } = session;
        session.habitat = null;
        perch.remove();
        // Removing the last support triggers Canopy's native takeoff. Keep
        // the same flock and the full transparent viewport during flight.
        delete player.dataset.habitat;
        player.setMap(mapFor(habitat, true));
        exitTimer = setTimeout(dispose, EXIT_GRACE_MS);
    }

    async function mount() {
        const current = { loading: true };
        session = current;
        try {
            const { SparrowScene } = await import(/* @vite-ignore */ PLAYER);
            if (session !== current) return;
            if (!SparrowScene) return dispose();
            const player = new SparrowScene();
            current.player = player;
            player.setAttribute("aria-hidden", "true");
            player.setAttribute("performance", "");
            player.setAttribute("lite", "");
            player.setAttribute("fps", "24");
            player.addEventListener("sparrow-error", () => {
                if (session === current) dispose();
            }, { once: true });
            // Start offstage. Only add landing areas once the player is ready.
            player.setMap(mapFor(requested, true));
            frame.append(player);
            await player.ready;
            if (session !== current) return;
            current.loading = false;
            show();
        } catch (error) {
            if (session !== current) return;
            dispose();
            console.warn("Could not load the gallery sparrows.", error);
        }
    }

    function sync() {
        const year = getYear();
        if (!isTimelineYear(year) || mobileMedia.matches || narrowMedia.matches || reducedMotion.matches ||
            concept?.classList.contains("is-revealing") || iframes.querySelector(".portfolio-card")) {
            return dispose();
        }
        if (projectShowcase.classList.contains("active") ||
            iframes.matches(".is-dealing, .has-picked-wrapper") ||
            iframes.querySelector(".is-preparing, .is-turning, .iframe-wrapper.active")) {
            if (session?.loading || document.hidden) return dispose();
            return depart();
        }
        // The performance player suspends its own clock in a background tab.
        if (document.hidden) {
            if (session?.loading) dispose();
            return;
        }
        requested = habitats[Number(year) % habitats.length];
        if (!session) void mount();
        else if (!session.loading && session.habitat !== requested) show();
    }

    // Card clicks, keyboard shortcuts, shared links and hotzone selections
    // all update the same deck. Ignore per-frame style changes.
    const observer = new MutationObserver(sync);
    const classes = { attributeFilter: ["class"] };
    observer.observe(projectShowcase, classes);
    observer.observe(iframes, { ...classes, childList: true, subtree: true });
    if (concept) observer.observe(concept, classes);
    new ResizeObserver(positionPerch).observe(iframes);
    iframes.addEventListener("transitionend", event => {
        if (event.propertyName === "transform" && event.target.parentElement === iframes) positionPerch();
    });
    for (const media of [mobileMedia, narrowMedia, reducedMotion]) media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
}
