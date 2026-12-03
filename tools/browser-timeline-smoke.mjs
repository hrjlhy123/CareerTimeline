import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { chromium } from "playwright";
import { build } from "vite";
import { WebSocketServer } from "ws";
import { TIMELINE_CONFIG } from "../timeline.config.js";
import { attachProjectSocket } from "./project-protocol.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const buildPrefix = path.resolve(root, "node_modules", ".timeline-browser-");
const output = await mkdtemp(buildPrefix);
const { startYear, endYear } = TIMELINE_CONFIG;
const projects = Array.from({ length: endYear - startYear + 1 }, (_, index) => {
    const year = startYear + index;
    return {
        name: `Sample project ${year}`,
        year,
        URLs: ["/fixture-preview"],
        dashboardKey: `${year}::Sample project ${year}`,
        architecture: {
            architectureAvailable: true,
            architectureMermaidPreview: `flowchart LR\n A["Frontend ${year}"] --> B["Backend"]`,
        },
    };
});
projects.push({
    ...projects.at(-1),
    name: "Sample companion project",
    dashboardKey: `${endYear}::Sample companion project`,
});

const app = express();
app.get("/fixture-preview", (_request, response) => response.send("<h1>Sample project preview</h1>"));
app.use(express.static(output));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (socket) => attachProjectSocket(socket, async (year) =>
    year === null ? projects : projects.filter((project) => project.year === year)
));

async function openPage(browser, origin, route, options) {
    const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
        ...options,
    });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:\/\//, (request) =>
        new URL(request.request().url()).origin === origin ? request.continue() : request.abort()
    );
    await page.goto(origin + route, { waitUntil: "domcontentloaded" });
    return { page, errors };
}

async function verifyGpuGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?modern");
    const warnings = [];
    page.on("console", (message) => {
        if (message.type() === "warning") warnings.push(message.text());
    });
    try {
        // Genuine neutral input cancels the optional default preview without
        // depending on a year-filter control or adding anything to the UI.
        await page.keyboard.press("Shift");
        await page.waitForFunction((count) =>
            document.querySelectorAll(".hotzone-list > li[data-year]").length === count,
        projects.length);
        const labels = page.locator(".timeList.is-ready > li[data-year]");
        await labels.first().waitFor({ state: "attached", timeout: 15000 });
        assert.equal(await labels.count(), 9, "The WebGPU renderer must initialize all nine slots");
        assert.equal(await page.locator("html.no-webgpu").count(), 0);
        const canvas = page.locator("canvas.timelineBelt");
        assert(await canvas.isVisible());
        const initialTransforms = await labels.evaluateAll((items) => items.map((item) => item.style.transform));
        const bounds = await canvas.boundingBox();
        const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const wheelTarget = await page.evaluate(({ x, y }) =>
            document.elementFromPoint(x, y)?.outerHTML.split(">")[0], point
        );
        await page.mouse.move(point.x, point.y);
        await page.mouse.wheel(0, -90);
        try {
            await page.waitForFunction((before) =>
                [...document.querySelectorAll(".timeList > li")].some((item, index) =>
                    item.style.transform !== before[index]
                ), initialTransforms, { timeout: 6000 }
            );
        } catch (error) {
            throw new Error(`The timeline did not scroll. Wheel target: ${wheelTarget}. ${warnings.join(" ")}`, { cause: error });
        }

        // Let an actual pointer hit the face of a visible board while the belt
        // may still have inertia, instead of waiting for a static bounding box.
        const board = await labels.evaluateAll((items) => {
            for (const item of items) {
                if (Number(item.style.opacity) < 0.95) continue;
                const box = item.getBoundingClientRect();
                const x = box.x + box.width / 2;
                const y = box.y + box.height / 2;
                if (item.contains(document.elementFromPoint(x, y))) return { x, y, year: item.dataset.year };
            }
            return null;
        });
        assert(board, "A front-facing year must be reachable by pointer");
        await page.mouse.click(board.x, board.y);
        const expectedCount = projects.filter((project) => project.year === Number(board.year)).length;
        await page.waitForFunction(({ year, count }) => {
            const projects = document.querySelectorAll(".hotzone-list > li[data-year]");
            return projects.length === count && [...projects].every((project) => project.dataset.year === year);
        }, { year: board.year, count: expectedCount });
        await page.getByRole("button", { name: `Open project: Sample project ${board.year}`, exact: true }).waitFor();
        assert.deepEqual(errors, []);
        console.log("WebGPU timeline renders, scrolls, and filters projects through WebSocket.");
    } finally {
        await page.close();
    }
}

async function verifyFallbackGallery(browser, origin) {
    const { page, errors } = await openPage(browser, origin, "/?noWebGPU");
    try {
        assert.equal(await page.locator("html.no-webgpu").count(), 1);
        await page.keyboard.press("Shift");
        await page.waitForFunction((count) =>
            document.querySelectorAll(".hotzone-list > li[data-year]").length === count,
        projects.length);
        assert.equal(await page.locator("canvas.timelineBelt").isVisible(), false);
        const renderedYears = await page.locator(".hotzone-list > li[data-year]")
            .evaluateAll((items) => items.map((item) => Number(item.dataset.year)).sort((a, b) => a - b));
        assert.deepEqual(renderedYears, projects.map((project) => project.year));
        await page.getByRole("button", { name: `Open project: Sample project ${startYear}`, exact: true }).waitFor();
        assert.deepEqual(errors, []);
        console.log("The complete project gallery remains available without WebGPU.");
    } catch (error) {
        const gallery = await page.evaluate(() => ({
            url: location.href,
            status: document.querySelector(".project-data-status [role=status]")?.textContent,
            projectCount: document.querySelectorAll(".hotzone-list > li[data-year]").length,
        }));
        throw new Error(`Fallback gallery failed: ${JSON.stringify({ ...gallery, errors })}`, { cause: error });
    } finally {
        await page.close();
    }
}

async function verifyArchitectureLens(page) {
    const node = page.locator(".architecture-bg-body > svg .node").first();
    const lens = page.locator(".architecture-lens");
    await node.hover();
    const box = await node.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(point.x, point.y);
    await lens.waitFor();

    const sample = await lens.evaluate((host, { x, y }) => {
        const source = host.parentElement.querySelector(".architecture-bg-body > svg");
        const copy = host.shadowRoot.querySelector("svg");
        const originalMatrix = source.getScreenCTM();
        const sampleMatrix = copy.getScreenCTM();
        const originalPoint = new DOMPoint(x, y).matrixTransform(originalMatrix.inverse());
        const magnifiedPoint = originalPoint.matrixTransform(sampleMatrix);
        return {
            error: Math.hypot(magnifiedPoint.x - x, magnifiedPoint.y - y),
            zoom: sampleMatrix.a / originalMatrix.a,
        };
    }, point);
    assert(sample.error < 2, `The magnified point drifted ${sample.error}px from the cursor`);
    assert(Math.abs(sample.zoom - 2.25) < 0.03);

    await page.mouse.click(point.x, point.y);
    await lens.locator("svg .is-architecture-node-selected").waitFor({ state: "attached" });
    await page.mouse.move(0, 0);
    await lens.waitFor({ state: "hidden" });
    console.log("The architecture lens magnifies the cursor point and keeps source nodes clickable.");
}

async function verifySharedProject(browser, origin, { mobile = false } = {}) {
    const params = new URLSearchParams({ noGraphics: "1", project: `Sample project ${endYear}` });
    if (!mobile) params.set("year", String(endYear));
    const { page, errors } = await openPage(browser, origin, `/?${params}`, mobile ? {
        userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        viewport: { width: 390, height: 844 },
    } : undefined);
    try {
        await page.locator("html.no-webgpu .iframe-wrapper.is-dashboard-pinned").waitFor({ state: "attached" });
        assert.equal(new URL(page.url()).origin, origin);
        const preview = page.frameLocator(".iframe-wrapper.is-dashboard-pinned iframe");
        await preview.getByRole("heading", { name: "Sample project preview" }).waitFor({ state: "attached" });
        if (!mobile) await verifyArchitectureLens(page);
        assert.deepEqual(errors, []);
        console.log(mobile
            ? "Project-only mobile share link restores its preview."
            : "Full share link restores its preview without WebGPU.");
    } finally {
        await page.close();
    }
}

let browser;
try {
    await build({
        root,
        configLoader: "native",
        resolve: { preserveSymlinks: true },
        build: { outDir: output, emptyOutDir: true },
        logLevel: "error",
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({
        args: ["--disable-crashpad-for-testing", "--enable-unsafe-webgpu", "--use-angle=swiftshader"],
    });
    await verifyGpuGallery(browser, origin);
    await verifyFallbackGallery(browser, origin);
    await verifySharedProject(browser, origin);
    await verifySharedProject(browser, origin, { mobile: true });
} finally {
    await browser?.close();
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => wss.close(resolve));
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    if (path.resolve(output).startsWith(buildPrefix)) {
        await rm(output, { recursive: true, force: true });
    }
}
