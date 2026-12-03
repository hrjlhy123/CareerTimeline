import test from "node:test";
import assert from "node:assert/strict";
import {
    createTimelineSlots,
    getTimelinePhase,
    updateTimelineSlots,
} from "./timeline-layout.js";
import { yearForOrdinal } from "./timeline-years.js";

const wrap = (value, length = 1) => ((value % length) + length) % length;
const phasesAt = (distance) =>
    Array.from({ length: 9 }, (_, slot) => wrap(0.5 - (slot - 3) / 9 + distance));

test("the belt starts with the three latest years on the front", () => {
    const config = { startYear: 2016, endYear: 2026 };
    const slots = createTimelineSlots(phasesAt(0), config);
    assert.deepEqual(
        slots.slice(1, 6).map((slot) => yearForOrdinal(slot.ordinal, config)),
        [2023, 2024, 2025, 2026, 2016],
    );
    const ordered = slots.toSorted((a, b) => b.phase - a.phase);
    assert.deepEqual(
        ordered.map((slot) => slot.ordinal),
        ordered.map((_, index) => ordered[0].ordinal + index),
    );
});

test("the initial center follows the configured end year, including short ranges", () => {
    const centerYears = (config) =>
        createTimelineSlots(phasesAt(0), config)
            .slice(2, 5)
            .map((slot) => yearForOrdinal(slot.ordinal, config));
    assert.deepEqual(centerYears({ startYear: 2020, endYear: 2031 }), [2029, 2030, 2031]);
    assert.deepEqual(centerYears({ startYear: 2020, endYear: 2021 }), [2021, 2020, 2021]);
    assert.deepEqual(centerYears({ startYear: 2020, endYear: 2020 }), [2020, 2020, 2020]);
});

test("mobile centers the last year with the first year just after it", () => {
    const config = { startYear: 2020, endYear: 2031 };
    const slots = createTimelineSlots(phasesAt(0), config, { centerLatest: true });
    assert.deepEqual(slots.slice(2, 5).map((slot) => yearForOrdinal(slot.ordinal, config)), [2030, 2031, 2020]);
});

test("a slot only changes ordinal at the rear seam and reverses exactly", () => {
    const slots = createTimelineSlots([0.98, 0.48, 0.25]);
    const original = slots.map((slot) => slot.ordinal);
    assert.equal(updateTimelineSlots(slots, [0.01, 0.51, 0.28]), 1);
    assert.deepEqual(slots.map((slot) => slot.ordinal), [original[0] + 3, ...original.slice(1)]);
    assert.equal(updateTimelineSlots(slots, [0.98, 0.48, 0.25]), -1);
    assert.deepEqual(slots.map((slot) => slot.ordinal), original);
});

test("nine slots carry eleven looping years consecutively through multiple laps", () => {
    const slots = createTimelineSlots(phasesAt(0));
    const initial = slots.map((slot) => slot.ordinal);
    const seenYears = new Set();

    for (let step = 1; step <= 1800; step++) {
        updateTimelineSlots(slots, phasesAt(step / 600));
        // Restrict the assertion to the entire visible/front half; the seam
        // may legitimately break ordinal order on the invisible rear half.
        const front = slots
            .filter((slot) => slot.phase > 0.25 && slot.phase < 0.75)
            .toSorted((a, b) => b.phase - a.phase);
        front.forEach((slot, index) => {
            const year = 2016 + wrap(slot.ordinal, 11);
            seenYears.add(year);
            if (index) {
                assert.equal(slot.ordinal, front[index - 1].ordinal + 1);
                assert.equal(wrap(year - (2016 + wrap(front[index - 1].ordinal, 11)), 11), 1);
            }
        });
    }
    assert.equal(seenYears.size, 11);
    assert.deepEqual(slots.map((slot) => slot.ordinal), initial.map((ordinal) => ordinal + 27));

    for (let step = 1799; step >= 0; step--) {
        updateTimelineSlots(slots, phasesAt(step / 600));
    }
    assert.deepEqual(slots.map((slot) => slot.ordinal), initial);
});

test("phase tracks both straights and curves without a front-side wrap", () => {
    const track = { top: 10, bottom: 0, middleZ: 0, radius: 2 };
    const phase = (y, z) => getTimelinePhase({ center: { y, z }, translation: { y: 0, z: 0 } }, track);

    assert.equal(phase(5, 2), 0);
    assert.equal(phase(5, -2), 0.5);
    assert(phase(0, -2) < phase(5, -2));
    assert(phase(10, -2) > phase(5, -2));
    assert(phase(12, 0) > phase(10, -2));
    assert(phase(-2, 0) < phase(0, -2));
    assert.equal(phase(5.001, 2) > 0.99, true);
    assert.equal(phase(4.999, 2) < 0.01, true);
});
