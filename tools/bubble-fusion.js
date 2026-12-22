// Scale the original shape and spring timelines to one total duration.
const FUSION_DURATION_MS = 200;
const OVAL_AT = 440;
const SPRING_MS = 1000;
const BLEND_AT = OVAL_AT - 60;
export const FUSION_RATE = (OVAL_AT + SPRING_MS) / FUSION_DURATION_MS;

// Work along the line of contact. Each quarter has two cubic arcs, from
// the outer pole through the shoulder to the shared waist at x = 0.
const mix = (a, b, t) => a + (b - a) * t;
const clamp = t => Math.max(0, Math.min(1, t));
const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));
const k = 4 / 3 * Math.tan(Math.PI / 16);
const q = Math.SQRT1_2;
const stretch = 1.33;
const ellipse = [1, 0, 1, k, q * (1 + k), q * (1 - k), q, q,
    q * (1 - k), q * (1 + k), k, 1, 0, 1];

function quarter(radius, halfGap, waist, rx, ry, spread, round) {
    const d = Math.sqrt(radius ** 2 - waist ** 2);
    const tangent = 4 / 3 * Math.tan(Math.acos(waist / radius) / 4);
    const lobe = [halfGap + radius, 0, halfGap + radius, 0.552285 * radius,
        halfGap + 0.552285 * radius, radius, halfGap, radius,
        halfGap * (1 - tangent * radius / d), radius,
        mix(halfGap * tangent * waist / d, halfGap * 0.36, round),
        waist + tangent * d * (1 - round), 0, waist];
    return lobe.map((v, i) => mix(v, ellipse[i] * (i % 2 ? ry : rx), spread));
}

export function fusionProfile(a, b, distance, radius, ms) {
    const flatten = smooth(ms / 150);
    const rupture = smooth((ms - 145) / 85);
    const t = clamp((ms - 190) / (OVAL_AT - 190));
    const spread = 1 - (1 - t) ** 2;
    const contact = Math.min(a, b) * mix(.17, .43, flatten);
    const along = radius * stretch;
    const across = radius / Math.sqrt(stretch);
    const side = r => {
        // Depth can make the projected centres closer than two radii.
        const gap = mix(r * Math.max(.52, distance / (a + b)), Math.sqrt(r * r - contact * contact), flatten);
        return quarter(r, gap, contact, along, across, spread, smooth((ms - 158) / 72));
    };
    return { left: side(a), right: side(b), contact, rupture, travel: smooth(t) };
}

function outline({ left, right }) {
    let d = 'M' + -left[0] + ' 0';
    function arc(points, sx, sy, start, step) {
        for (let n = 0; n < 6; n++) {
            const i = start + step * n;
            d += (n % 3 ? ' ' : 'C') + (sx * points[i]).toFixed(2) + ' ' + (sy * points[i + 1]).toFixed(2);
        }
    }
    arc(left, -1, -1, 2, 2);
    arc(right, 1, -1, 10, -2);
    arc(right, 1, 1, 2, 2);
    arc(left, -1, 1, 10, -2);
    return d + 'Z';
}

// The remnant oscillates along the collision axis. Adjust both transverse
// radii together to conserve volume, without rotating the lettering.
export function axialStretch(t) {
    const wave = Math.exp(-4.8 * t) * (Math.cos(19 * t) + 4.8 / 19 * Math.sin(19 * t));
    return 1 + (stretch - 1) * wave * (1 - smooth((t - .75) / .25));
}

function relaxation(angle, shiftX, shiftY) {
    const surface = [], labels = [];
    const deform = x => `rotate(${angle}rad) scale(${x},${1 / Math.sqrt(x)}) rotate(${-angle}rad)`;
    for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        const x = axialStretch(t);
        const offset = 1 - smooth(t / .36);
        const translate = `translate(${shiftX * offset}px,${shiftY * offset}px)`;
        surface.push({ transform: translate + ' ' + deform(x) });
        labels.push({ transform: deform(1 / x) });
    }
    return { surface, labels };
}

let serial = 0;
const projectedRadius = b => b.diameter * (1 - b.depth * .045) / 2;

// A short-lived vector surface lets both lobes share a single continuous
// highlight. It is only present between first compression and the oval.
export function beginFusion({ body, old, absorbed }, reveal) {
    const bubble = body.element, incoming = absorbed.element;
    const dx = absorbed.x - old.x, dy = absorbed.y - old.y;
    const angle = Math.atan2(dy, dx);
    const distance = Math.hypot(dx, dy);
    const a = projectedRadius(old), b = projectedRadius(absorbed), radius = projectedRadius(body);
    const x = old.x + dx * a / (a + b), y = old.y + dy * a / (a + b);
    // Leave enough room for a tilted oval near the top and right edges.
    const dock = bubble.parentElement;
    const extent = theta => radius * Math.hypot(stretch * Math.cos(theta), Math.sin(theta) / Math.sqrt(stretch));
    const inset = (v, r, size) => Math.max(0, r + 3 - v) - Math.max(0, v + r + 3 - size);
    const shiftX = inset(body.x, extent(angle), dock.clientWidth);
    const shiftY = inset(body.y, extent(angle + Math.PI / 2), dock.clientHeight);
    const frames = relaxation(angle, shiftX, shiftY);
    const id = 'fusion-' + ++serial;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('bubble-fusion');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.zIndex = Math.round(60 - body.depth * 20);
    svg.style.setProperty('--film-fade', .1 * clamp((body.diameter - 60) / 240));
    svg.innerHTML = `
      <defs>
        <linearGradient id="${id}-film" x2="1" y2=".25">
          <stop stop-color="#72fcff"/><stop offset=".19" stop-color="#698aff"/>
          <stop offset=".37" stop-color="#ff75ce"/><stop offset=".53" stop-color="#ffdd76"/>
          <stop offset=".73" stop-color="#48edc9"/><stop offset=".89" stop-color="#b387ff"/>
          <stop offset="1" stop-color="#ff84ab"/>
        </linearGradient>
        <linearGradient id="${id}-gloss" x1="0" y1="1" x2=".23" y2="0">
          <stop stop-color="#ffd789"/><stop offset=".23" stop-color="#f644bc"/>
          <stop offset=".47" stop-color="#424cff"/><stop offset=".76" stop-color="#30fff1"/>
          <stop offset=".92" stop-color="#a049f1"/><stop offset="1" stop-color="#f9adb4"/>
        </linearGradient>
        <filter id="${id}-soft" color-interpolation-filters="sRGB">
          <feGaussianBlur stdDeviation="${radius * .031}"/>
        </filter>
        <path id="${id}-shape" pathLength="1000"/>
        <clipPath id="${id}-clip"><use href="#${id}-shape"/></clipPath>
      </defs>
      <g>
        <use class="fusion-glass" href="#${id}-shape"/>
        <g clip-path="url(#${id}-clip)" fill="none" stroke-linejoin="round" stroke-linecap="round">
          <g stroke="url(#${id}-film)" class="fusion-film">
            <g filter="url(#${id}-soft)">
              <use href="#${id}-shape" stroke-width="${radius * .39}" opacity=".25"/>
              <use href="#${id}-shape" stroke-width="${radius * .31}" opacity=".58"
                stroke-dasharray="42 57 11 28 48 62 8 43"/>
              <use href="#${id}-shape" stroke-width="${radius * .2}" opacity=".92"/>
              <use href="#${id}-shape" stroke-width="${radius * .12}" stroke="url(#${id}-gloss)"/>
            </g>
            <use href="#${id}-shape" stroke-width="${radius * .046}" opacity=".8"/>
          </g>
          <use href="#${id}-shape" stroke="white" opacity=".54" stroke-width="8"
            stroke-dasharray="1 17 2 7 46 282 18 101"/>
        </g>
        <use href="#${id}-shape" fill="none" stroke="white" opacity=".8" stroke-width="1.3"/>
        <path fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>
      </g>`;
    const group = svg.querySelector('g');
    const shape = svg.querySelector('path');
    const seam = group.lastElementChild;
    dock.append(svg);
    incoming.inert = bubble.inert = true;
    let revealed = false;

    return elapsed => {
        const ms = elapsed * FUSION_RATE;
        const done = ms >= OVAL_AT;
        if (!revealed && ms >= BLEND_AT) {
            revealed = true;
            incoming.remove();
            reveal(Number.isFinite(ms));
            if (!done) bubble.style.transform = frames.surface[0].transform;
        }
        if (done) {
            bubble.style.removeProperty('transform');
            bubble.style.removeProperty('opacity');
            bubble.inert = false;
            svg.remove();
            if (Number.isFinite(ms)) {
                // Carry any time beyond the oval into the first spring frame.
                const start = document.timeline.currentTime - (ms - OVAL_AT) / FUSION_RATE;
                const duration = SPRING_MS / FUSION_RATE;
                bubble.animate(frames.surface, { duration }).startTime = start;
                for (const label of bubble.querySelectorAll('.line, button')) {
                    label.animate(frames.labels, { duration, composite: 'add' }).startTime = start;
                }
            }
            return true;
        }
        const profile = fusionProfile(a, b, distance, radius, ms);
        const { contact, rupture, travel } = profile;
        group.setAttribute('transform', `translate(${mix(x, body.x + shiftX, travel)} ${mix(y, body.y + shiftY, travel)}) rotate(${angle * 180 / Math.PI})`);
        shape.setAttribute('d', outline(profile));
        // A pinhole opens at the centre, and the two ends retract towards the rim.
        const front = contact * rupture;
        seam.setAttribute('d', `M0 ${-contact}V${-front}M0 ${contact}V${front}`);
        seam.setAttribute('opacity', .84 * (1 - rupture));
        const opacity = smooth(ms / 110) * (1 - smooth((ms - BLEND_AT) / (OVAL_AT - BLEND_AT)));
        svg.style.opacity = opacity;
        bubble.style.opacity = 1 - opacity;
        if (!revealed) incoming.style.opacity = 1 - opacity;
        return false;
    };
}
