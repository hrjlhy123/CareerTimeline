import test from "node:test";
import assert from "node:assert/strict";
import { initPortfolioPrint } from "./portfolio-print.js";

function setup(t, { year = "all", previewYear = "2025", projects = [
    { year: "2017", name: "Old project" },
    { year: "2025", name: "Selected project" },
] } = {}) {
    const originals = Object.fromEntries(
        ["window", "document", "fetch"].map((name) => [name, globalThis[name]])
    );
    t.after(() => {
        for (const [name, value] of Object.entries(originals)) {
            if (value === undefined) delete globalThis[name];
            else globalThis[name] = value;
        }
    });

    let currentYear = year;
    let article;
    let beforePrint;
    let printed = 0;
    let fetched = 0;
    const elements = projects.map((project) => ({
        dataset: { year: project.year },
        querySelector: () => ({ textContent: project.name }),
    }));
    function createElement(tag) {
        return {
            tag,
            children: [],
            textContent: "",
            appendChild(child) { this.children.push(child); },
            replaceChildren(...children) { this.children = children; },
        };
    }

    globalThis.window = {
        print() { printed++; },
        addEventListener(name, listener) {
            if (name === "beforeprint") beforePrint = listener;
        },
    };
    globalThis.document = {
        body: { appendChild(element) { article = element; } },
        createElement,
        querySelector: () => ({ dataset: { year: previewYear } }),
        querySelectorAll: () => elements,
        addEventListener() {},
    };
    globalThis.fetch = async () => { fetched++; throw new Error("No legacy page"); };
    initPortfolioPrint({ getCurrentYear: () => currentYear });

    return {
        populate: () => beforePrint(),
        setYear(value) { currentYear = value; },
        get article() { return article; },
        get printed() { return printed; },
        get fetched() { return fetched; },
    };
}

test("printing the all-projects list retains every year despite the selected card's theme", (t) => {
    const view = setup(t);
    view.populate();
    assert.equal(view.article.children[1].textContent, "Projects");
    assert.deepEqual(view.article.children[2].children.map((item) => item.textContent), [
        "2017 · Old project", "2025 · Selected project",
    ]);
});

test("filtered printing follows the current list year, not the preview theme", (t) => {
    const view = setup(t, { year: 2017, previewYear: "2025" });
    view.populate();
    assert.equal(view.article.children[1].textContent, "Projects from 2017");
    assert.deepEqual(view.article.children[2].children.map((item) => item.textContent), ["Old project"]);

    view.setYear(2025);
    view.populate();
    assert.equal(view.article.children[1].textContent, "Projects from 2025");
    assert.deepEqual(view.article.children[2].children.map((item) => item.textContent), ["Selected project"]);
});

test("empty years print their real range without including another year's projects", async (t) => {
    const view = setup(t, { year: 2026 });
    await window.print();
    assert.equal(view.article.children[1].textContent, "Projects from 2026");
    assert.equal(view.article.children[2].children.length, 0);
    assert.equal(view.printed, 1);
    assert.equal(view.fetched, 0, "A filtered print must not be replaced by the full legacy portfolio.");
});
