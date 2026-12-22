import template from "../resources/bubble-film.svg?raw";

// Interference bands, ordered from the inner reflection towards the rim.
const palettes = [
    ["#008aff", "#23caff", "#ff24bd", "#ff8643", "#ffdc19", "#ff53a4"],
    ["#05c6ff", "#0bf8eb", "#007eff", "#2444ff", "#a94bff", "#52dcff"],
    ["#cf46ff", "#00beff", "#31e6ac", "#ef23de", "#ffb32f", "#1eefff"],
    ["#ff7800", "#ff4851", "#b720ba", "#ff8000", "#ffc113", "#ffdd60"],
];
const prism = ["#00e9ff", "#684bff", "#ff30ca", "#ffba24", "#22ffb3", "#42baff"];
const between = (a, b) => a + (b - a) * Math.random();
let paletteIndex = Math.floor(Math.random() * palettes.length);
let seed = Math.floor(Math.random() * 9000);
let source;

// Fade by up to ten percentage points between the 60px loader and a
// 300px merged bubble. Layout size ignores temporary impact deformation.
const filmSizes = new ResizeObserver((entries, observer) => {
    for (const { target, contentRect } of entries) {
        if (!target.isConnected) {
            observer.unobserve(target);
            continue;
        }
        if (!contentRect.width) continue;
        const fraction = Math.max(0, Math.min(1, (contentRect.width - 60) / 240));
        target.style.setProperty("--film-fade", (0.10 * fraction).toFixed(5));
    }
});

// Generate the film once, not on every frame. A unique displacement field
// gives even two bubbles from the same colour family different contours.
export function applyBubbleFilm(element) {
    source ??= new DOMParser().parseFromString(template, "image/svg+xml").documentElement;
    const film = source.cloneNode(true);
    const isPrism = element.dataset.invite === "ABC";
    const palette = isPrism ? prism : palettes[paletteIndex++ % palettes.length];
    palette.forEach((value, i) => film.style.setProperty("--" + "abcdef"[i], value));
    for (const name of ["flow", "pool", "tide"]) {
        film.style.setProperty("--" + name, between(2.1, 5.1).toFixed(2) + "s");
    }
    const noise = film.querySelector("feTurbulence");
    if (isPrism) noise.setAttribute("numOctaves", "3");
    noise.setAttribute("seed", ++seed);
    noise.setAttribute("baseFrequency", [between(0.019, 0.042), between(0.035, 0.068)]
        .map(n => n.toFixed(3)).join(" "));
    film.querySelector('feDisplacementMap[in="SourceGraphic"]').setAttribute("scale", between(24, 41).toFixed(1));
    for (const id of ["upper", "lower"]) {
        const gradient = film.querySelector("#" + id);
        gradient.setAttribute("cx", Math.round(between(102, 154)));
        gradient.setAttribute("cy", Math.round(between(147, 159)));
    }
    const currents = film.querySelectorAll("feOffset animate");
    for (const current of currents) {
        current.setAttribute("dur", between(4.6, 8.2).toFixed(2) + "s");
        current.setAttribute("begin", -between(0, 5).toFixed(2) + "s");
    }
    const url = () => "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(film));
    element.style.setProperty("--film-moving", `url("${url()}#motion")`);
    // SMIL runs independently of CSS, so leave it out of the still version.
    for (const current of currents) current.remove();
    element.style.setProperty("--film-still", `url("${url()}")`);
    element.style.setProperty("--film-delay", -between(0, 6) + "s");
    filmSizes.observe(element);
}
