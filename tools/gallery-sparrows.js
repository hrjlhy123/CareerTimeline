import { isTimelineYear } from "./timeline-years.js";

const PLAYER = "https://sparrows.hrjlhy.com/v1/player.js";
// Allow the longest turn and flight to finish before releasing the SVG atlas.
const EXIT_GRACE_MS = 4500;

const DECK_GAP_PX = 140;
const areaSelector = ".sparrow-area";

// Canopy assigns arrivals to supports in turn. Give both halves of the
// floor a landing even with just two birds, with no gap between them.
function floorShapes(kind) {
    return [
        { kind, selector: areaSelector, x0: 0, x1: 1, y0: 0.5, y1: 1 },
        { kind, selector: areaSelector, x0: 0, x1: 1, y0: 0, y1: 0.5 },
    ];
}

const firstGroundYear = 2024;
const habitats = [
    { name: "ground", fieldSpan: 13.5, shapes: floorShapes("ground") },
    // Swap the landing bands so each bird travels between the two floor views.
    { name: "perspective", fieldSpan: 12, shapes: floorShapes("perspective").reverse() },
    { name: "perch", fieldSpan: 18, shapes: [
        { kind: "wall", selector: areaSelector },
        { kind: "line", selector: ".sparrow-perch" },
    ] },
];

function mapFor(habitat, empty = false) {
    return {
        settings: {
            birdCount: habitat.birdCount, fieldSpan: habitat.fieldSpan, groundAngle: 20,
            shadows: true, depthOfField: true, aperture: 8, blurLimit: 4, showRanges: false,
        },
        shapes: empty ? [] : habitat.shapes,
    };
}

// Overlapping floors can keep the same landing points on a map change.
// Resolve the new anchors separately so the resident birds fly between them.
// Keep this adapter optional so other player versions can use setMap alone.
function transferFlock(player) {
    const stage = player.lab?.stage;
    const { Stage, syncBindings } = player.core ?? {};
    if (!Stage || !syncBindings || !player.viewport || !player.records ||
        !stage?.layout || !stage.seats || !stage.begin || stage.away) return;

    const space = player.viewport();
    if (!space?.width || !space.height) return;
    const target = new Stage([], []);
    const { time } = player.lab;
    syncBindings(target, player.records, space.width, space.height, time, null, space);
    if (target.standby) return;

    const previousSupports = stage.supports;
    stage.layout(target.shapes);
    stage.records = player.records;
    // A direct flight skips the player's usual arrival seed refresh.
    stage.seatSeed = Math.floor(Math.random() * 0x100000000);
    const seats = stage.seats(space.width / space.height);
    stage.actors.forEach((actor, index) => {
        // Canopy animates arrivals, departures and birds already in flight.
        if (seats[index] && !actor.route && previousSupports.includes(actor.at.shape)) {
            stage.begin(actor, seats[index], time, "fly");
        }
    });
}

export function initGallerySparrows({ projectShowcase, iframes, mobileMedia, narrowMedia, getYear }) {
    const frame = projectShowcase.closest(".mainFrame");
    const concept = frame.querySelector(".mailboxSlot");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const area = document.createElement("span");
    area.className = "sparrow-area";
    area.setAttribute("aria-hidden", "true");
    const perch = document.createElement("span");
    perch.className = "sparrow-perch";

    let session = null;
    let requested = null;
    let exitTimer;

    function positionArea() {
        if (!area.isConnected) return;
        // Include the rotated corners and all staggered cards in the gap.
        const { left, width } = frame.getBoundingClientRect();
        let right = left;
        for (const card of iframes.children) {
            right = Math.max(right, card.getBoundingClientRect().right);
        }
        const deckEdge = right - left;
        // Allow room for the flock even in a small, wide window.
        const gap = Math.min(DECK_GAP_PX, (width - deckEdge) / 3);
        area.style.left = Math.max(width / 2, deckEdge + gap) + "px";
    }

    function dispose() {
        clearTimeout(exitTimer);
        area.remove();
        session?.player?.remove();
        session = null;
    }

    function show() {
        clearTimeout(exitTimer);
        const { player, habitat } = session;
        session.habitat = requested;
        if (habitat?.name === requested.name) {
            positionArea();
            player.configure({ birdCount: requested.birdCount });
            return;
        }
        if (requested.name === "perch") area.append(perch);
        else perch.remove();
        if (!area.isConnected) player.before(area);
        positionArea();
        player.dataset.habitat = requested.name;
        player.setMap(mapFor(requested));
        if (habitat) {
            try {
                transferFlock(player);
            } catch (error) {
                // A newer v1 release may change its internal stage API.
                console.warn("Falling back to the default sparrow map change.", error);
                player.setMap(mapFor(requested));
            }
        }
    }

    function depart() {
        if (!session?.habitat) return;
        const { player, habitat } = session;
        session.habitat = null;
        area.remove();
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
        const year = Number(getYear());
        if (!isTimelineYear(year) || iframes.querySelector(".portfolio-card")) {
            requested = null;
            return dispose();
        }
        if (mobileMedia.matches || narrowMedia.matches || reducedMotion.matches ||
            concept?.classList.contains("is-revealing")) {
            return dispose();
        }
        if (projectShowcase.classList.contains("active") ||
            iframes.classList.contains("has-picked-wrapper") ||
            iframes.querySelector(".is-preparing, .is-turning, .iframe-wrapper.active")) {
            if (session?.loading || document.hidden) return dispose();
            return depart();
        }
        // The performance player suspends its own clock in a background tab.
        if (document.hidden) {
            if (session?.loading) dispose();
            return;
        }
        // Keep the old supports until the new cards reach their final bounds.
        if (iframes.classList.contains("is-dealing")) return;
        // Roll once per year change, including years that share a habitat.
        if (requested?.year !== year) {
            const counts = [2, 3, 4, 5, 6].filter(count => count !== requested?.birdCount);
            const birdCount = counts[Math.floor(Math.random() * counts.length)];
            const habitat = habitats.at((year - firstGroundYear) % habitats.length);
            requested = { ...habitat, year, birdCount };
        }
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
    const resize = new ResizeObserver(positionArea);
    resize.observe(frame);
    resize.observe(iframes);
    iframes.addEventListener("transitionend", event => {
        if (event.target.parentElement === iframes && ["transform", "left"].includes(event.propertyName)) positionArea();
    });
    for (const media of [mobileMedia, narrowMedia, reducedMotion]) media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
}
