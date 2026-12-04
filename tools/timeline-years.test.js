import test from "node:test";
import assert from "node:assert/strict";
import { TIMELINE_CONFIG } from "../timeline.config.js";
import {
    getMobileYearInk,
    getTimelineRange,
    yearForOrdinal,
    isTimelineYear,
    getYearTheme,
} from "./timeline-years.js";

test("the shared default range contains both newly requested endpoints", () => {
    assert.deepEqual(getTimelineRange(), { startYear: 2016, endYear: 2026, count: 11 });
    assert.equal(isTimelineYear("2016"), true);
    assert.equal(isTimelineYear(2026), true);
    assert.equal(isTimelineYear(2015), false);
    assert.equal(isTimelineYear("2027"), false);
    for (const invalid of [null, undefined, true, "", "all", "2016x", 2016.5]) {
        assert.equal(isTimelineYear(invalid), false);
    }
});

test("years wrap forward and backward independently of the nine panel slots", () => {
    const years = Array.from({ length: 25 }, (_, index) => yearForOrdinal(index - 12));
    assert.deepEqual(years, [
        2026, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025,
        2026, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025,
        2026, 2016, 2017,
    ]);
    assert.equal(yearForOrdinal(110_000), 2016);
    assert.equal(yearForOrdinal(-110_001), 2026);
    assert.throws(() => yearForOrdinal(1.5), /safe integer/);
});

test("one-year and shorter ranges also wrap without changing panel count", () => {
    const singleYear = { startYear: 2026, endYear: 2026 };
    for (const ordinal of [-100, -1, 0, 1, 9, 100]) {
        assert.equal(yearForOrdinal(ordinal, singleYear), 2026);
    }
    const shortRange = { startYear: 2024, endYear: 2026 };
    assert.deepEqual(
        Array.from({ length: 9 }, (_, index) => yearForOrdinal(index, shortRange)),
        [2024, 2025, 2026, 2024, 2025, 2026, 2024, 2025, 2026]
    );
});

test("invalid configuration fails with an actionable filename", () => {
    assert.equal(Object.isFrozen(TIMELINE_CONFIG), true);
    for (const config of [
        { startYear: 2027, endYear: 2026 },
        { startYear: 2016.5, endYear: 2026 },
        { startYear: 0, endYear: 2026 },
        { startYear: 2016, endYear: 10000 },
        { startYear: "2016", endYear: 2026 },
    ]) {
        assert.throws(() => getTimelineRange(config), /timeline\.config\.js/);
    }
});

test("year themes retain legacy colors and extend stably in both directions", () => {
    assert.deepEqual(getYearTheme(2017), {
        "--year-rgb": "255 0 0",
        "--year-accent-rgb": "255 153 153",
        "--year-card-filter": "hue-rotate(-200deg)",
    });
    assert.equal(getYearTheme(2022)["--year-rgb"], "0 127 255");
    assert.equal(getYearTheme("2025")["--year-rgb"], "255 20 147");
    assert.deepEqual(getYearTheme(2016), getYearTheme(2025));
    assert.deepEqual(getYearTheme(2026), getYearTheme(2017));
    assert.equal(getYearTheme("all")["--year-card-filter"], "none");
});

test("mobile year lettering repeats a stable set of twelve distinct ink palettes", () => {
    const inks = Array.from({ length: 12 }, (_, index) => getMobileYearInk(2016 + index));
    assert.equal(new Set(inks.map(([, ink]) => ink)).size, 12);
    assert.deepEqual(getMobileYearInk("2026"), getMobileYearInk(2026));
    assert.deepEqual(getMobileYearInk(2028), inks[0]);
    assert.deepEqual(getMobileYearInk(2015), inks.at(-1));
});
