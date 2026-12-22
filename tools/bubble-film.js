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
        target.classList.toggle("is-large-bubble", contentRect.width >= 320);
    }
});

// Bake the SVG filters into two small textures once. Only their blend and
// slight drift animate, even when a merged bubble grows to fill the screen.
function paintPhase(layer, film, side, phase) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    layer.append(canvas);
    film.setAttribute("width", side);
    film.setAttribute("height", side);
    const current = film.querySelector("feOffset");
    current.setAttribute("dx", 7 * phase);
    current.setAttribute("dy", -5 * phase);
    film.querySelector("#crest").setAttribute("transform", `translate(${6 * phase} 0)`);
    film.querySelector("#pool").setAttribute("transform", `translate(${-6 * phase} 0)`);
    const image = new Image();
    image.onload = () => {
        if (!canvas.isConnected) return;
        const context = canvas.getContext("2d");
        context.filter = `hue-rotate(${phase * 16}deg)`;
        context.drawImage(image, 0, 0);
    };
    image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(film));
}

export function applyBubbleFilm(element) {
    source ??= new DOMParser().parseFromString(template, "image/svg+xml").documentElement;
    const film = source.cloneNode(true);
    const isPrism = element.dataset.invite === "ABC";
    const palette = isPrism ? prism : palettes[paletteIndex++ % palettes.length];
    palette.forEach((value, i) => film.style.setProperty("--" + "abcdef"[i], value));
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
    const layer = document.createElement("div");
    layer.className = "bubble-film";
    layer.setAttribute("aria-hidden", "true");
    const loader = element.classList.contains("project-data-status");
    const side = loader ? 96 : Math.min(320, Math.ceil(220 * window.devicePixelRatio));
    const seconds = loader ? 3 : Math.round(between(3, 6));
    layer.style.animationDuration = seconds + "s";
    layer.style.animationTimingFunction = `steps(${24 * seconds}, end)`;
    layer.style.animationDelay = -between(0, seconds) + "s";
    element.querySelector(".bubble-film")?.remove();
    element.prepend(layer);
    paintPhase(layer, film, side, -1);
    paintPhase(layer, film, side, 1);
    filmSizes.observe(element);
}
