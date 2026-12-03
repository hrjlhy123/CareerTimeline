import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

test("the production timeline entry emits and references all four WGSL assets", async () => {
    const root = new URL("../", import.meta.url);
    const bundle = await build({
        configFile: false,
        root: fileURLToPath(root),
        logLevel: "silent",
        resolve: { preserveSymlinks: true },
        build: {
            write: false,
            minify: false,
            assetsInlineLimit: 0,
            rollupOptions: { input: fileURLToPath(new URL("3D_model.js", root)) },
        },
    });
    const entry = bundle.output.find((item) => item.type === "chunk" && item.isEntry);
    assert(entry, "The renderer entry must be present");

    for (const file of ["vertex3D.wgsl", "fragment.wgsl", "vertex2D.wgsl", "composite.wgsl"]) {
        const shader = await readFile(new URL(file, root), "utf8");
        const asset = bundle.output.find((item) =>
            item.type === "asset" && item.fileName.endsWith(".wgsl") &&
            Buffer.from(item.source).toString("utf8") === shader
        );
        assert(asset, `${file} must be included in the production build`);
        assert(entry.code.includes(asset.fileName), `The renderer must fetch the built URL for ${file}`);
    }
});
