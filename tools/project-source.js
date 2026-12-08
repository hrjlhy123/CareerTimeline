import { sanitizeProjectUrl } from "./project-preview.js";

export const GALLERY_PROJECT_SOURCE = "hrjlhy.com";
const sourceParam = "utm_source";

export function normalizeProjectSource(value) {
    if (typeof value !== "string") return null;
    const source = value.trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
    return /^[a-z0-9](?:[a-z0-9._-]{0,78}[a-z0-9])?$/.test(source) ? source : null;
}

export function getProjectEntrySource(params, referrer) {
    const tagged = normalizeProjectSource(params.get(sourceParam));
    if (tagged) return tagged;

    const url = sanitizeProjectUrl(referrer, "about:blank");
    return normalizeProjectSource(new URL(url).hostname) ?? "direct";
}

export function tagGalleryProjectUrl(rawUrl, baseUrl) {
    const safeUrl = sanitizeProjectUrl(rawUrl, baseUrl);
    if (safeUrl === "about:blank") return "";
    const url = new URL(safeUrl);
    url.searchParams.set(sourceParam, GALLERY_PROJECT_SOURCE);
    return url.href;
}
