import { TIMELINE_CONFIG } from "../timeline.config.js";

export function getTimelineRange(config = TIMELINE_CONFIG) {
    const { startYear, endYear } = config;

    if (
        !Number.isSafeInteger(startYear) ||
        !Number.isSafeInteger(endYear) ||
        startYear < 1 ||
        endYear > 9999 ||
        endYear < startYear
    ) {
        throw new RangeError(
            "timeline.config.js: startYear and endYear must be integer years between 1 and 9999, with startYear <= endYear."
        );
    }

    return { startYear, endYear, count: endYear - startYear + 1 };
}

// Validate once during module loading so bad configuration fails clearly on
// both the frontend and backend, before it can produce mismatched navigation.
getTimelineRange();

function modulo(value, count) {
    return ((value % count) + count) % count;
}

export function yearForOrdinal(ordinal, config = TIMELINE_CONFIG) {
    if (!Number.isSafeInteger(ordinal)) {
        throw new TypeError("A timeline ordinal must be a safe integer.");
    }

    const { startYear, count } = getTimelineRange(config);
    return startYear + modulo(ordinal, count);
}

export function isTimelineYear(value, config = TIMELINE_CONFIG) {
    const { startYear, endYear } = getTimelineRange(config);

    if (
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && !/^\d+$/.test(value.trim()))
    ) {
        return false;
    }

    const year = Number(value);
    return Number.isSafeInteger(year) && year >= startYear && year <= endYear;
}

// Preserve the original 2017–2025 colors. Added years reuse the same palette,
// independently of the configured start year, so existing years keep their look.
const YEAR_THEMES = [
    ["255 0 0", "255 153 153", -200],
    ["255 127 0", "255 204 153", -160],
    ["255 255 0", "255 255 153", -120],
    ["0 255 0", "153 255 153", -80],
    ["0 255 255", "153 255 255", -40],
    ["0 127 255", "153 204 255", 0],
    ["139 0 255", "203 153 255", 40],
    ["255 0 255", "255 153 255", 80],
    ["255 20 147", "255 161 221", 120],
];

// Discover's paper-print palettes, deepened for small lettering on frosted glass.
const MOBILE_YEAR_INKS = [
    ["#293c31", "#4e6647"], // Contour
    ["#522f37", "#883e31"], // Bauhaus
    ["#243e5a", "#3b6475"], // Seigaiha
    ["#49341d", "#735520"], // Deco
    ["#394325", "#586732"], // Botanical
    ["#592f39", "#844b49"], // Terrazzo
    ["#4a3b36", "#6d5146"], // Linen
    ["#1f385a", "#2a6291"], // Cyanotype
    ["#38274d", "#674a7c"], // Marble
    ["#234738", "#34705e"], // Argyle
    ["#553318", "#874b23"], // Sunprint
    ["#293750", "#515e87"], // Papercut
];

export function getMobileYearInk(year) {
    return MOBILE_YEAR_INKS[modulo(year - 2016, MOBILE_YEAR_INKS.length)];
}

export function getYearTheme(value) {
    const year = Number(value);
    const isYear =
        (typeof value === "number" ||
            (typeof value === "string" && /^\d+$/.test(value.trim()))) &&
        Number.isSafeInteger(year) &&
        year >= 1 && year <= 9999;

    if (!isYear) {
        return {
            "--year-rgb": "255 255 255",
            "--year-accent-rgb": "226 232 229",
            "--year-card-filter": "none",
        };
    }

    const [rgb, accent, hue] = YEAR_THEMES[modulo(year - 2017, YEAR_THEMES.length)];
    return {
        "--year-rgb": rgb,
        "--year-accent-rgb": accent,
        "--year-card-filter": `hue-rotate(${hue}deg)`,
    };
}
