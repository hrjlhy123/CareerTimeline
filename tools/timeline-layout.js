import { getTimelineRange } from "./timeline-years.js";

const wrap = (value, length = 1) => ((value % length) + length) % length;

export function getCenteredTimelineSlot(slots) {
    return slots.reduce((nearest, slot) =>
        Math.abs(slot.phase - 0.5) < Math.abs(nearest.phase - 0.5) ? slot : nearest,
    );
}

export function getMobileTimelinePlateVisibility(rotation) {
    const facing = Math.cos(rotation);
    const fade = Math.max(0, Math.min(1, (facing - 0.12) / 0.70));
    return fade * fade * (3 - 2 * fade);
}

/**
 * Project a board's current centre onto the closed belt, with phase zero at
 * the middle of its hidden rear straight. Positive phase moves up the front.
 */
export function getTimelinePhase(state, track) {
    const y = state.center.y + state.translation.y;
    const z = state.center.z + state.translation.z;
    const { top, bottom, middleZ, radius } = track;
    const straightLength = top - bottom;
    const halfArc = Math.PI * radius;
    const circumference = 2 * (straightLength + halfArc);
    let distance;

    if (y > top) {
        const angle = Math.atan2(y - top, middleZ - z);
        distance = straightLength + radius * angle;
    } else if (y < bottom) {
        const angle = Math.atan2(bottom - y, z - middleZ);
        distance = 2 * straightLength + halfArc + radius * angle;
    } else if (z < middleZ) {
        distance = y - bottom;
    } else {
        distance = straightLength + halfArc + top - y;
    }

    const rearSeam = 1.5 * straightLength + halfArc;
    return wrap((distance - rearSeam) / circumference);
}

/**
 * Center the newest year on mobile, or the penultimate year on desktop.
 * Keep the logical sequence's discontinuity at the hidden rear seam.
 */
export function createTimelineSlots(initialPhases, config, { centerLatest = false } = {}) {
    if (!initialPhases.length) return [];

    const { count } = getTimelineRange(config);
    const ordered = initialPhases
        .map((phase, slotIndex) => ({ slotIndex, phase: wrap(phase) }))
        .sort((a, b) => b.phase - a.phase);
    const anchor = getCenteredTimelineSlot(ordered);
    const centeredOrdinal = centerLatest ? count - 1 : Math.max(0, count - 2);
    const firstOrdinal = centeredOrdinal - ordered.indexOf(anchor);
    const slots = new Array(initialPhases.length);

    ordered.forEach((slot, rank) => {
        slots[slot.slotIndex] = { ...slot, ordinal: firstOrdinal + rank };
    });
    return slots;
}

/**
 * Recycle each physical slot only when it crosses the hidden rear seam.
 * Phase sampling follows rendered board motion (including the old per-lap
 * reset), so reversing or cancelling queued wheel input needs no special case.
 * A rendered step must be shorter than half a belt; the renderer's speed cap
 * keeps it far below this limit.
 */
export function updateTimelineSlots(slots, nextPhases) {
    let movement = 0;

    slots.forEach((slot, index) => {
        const phase = wrap(nextPhases[index]);
        const difference = phase - slot.phase;
        const delta = difference - Math.round(difference);
        const crossings = Math.round(slot.phase + delta - phase);

        slot.ordinal += crossings * slots.length;
        slot.phase = phase;
        movement += delta;
    });

    return Math.abs(movement) > 1e-8 ? Math.sign(movement) : 0;
}
