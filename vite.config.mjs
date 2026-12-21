import { defineConfig, loadEnv } from "vite";
import { gzipSync } from "node:zlib";
import { getBackendProxyTarget } from "./tools/server-settings.js";

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const proxy = {
    "/ws": {
      target: getBackendProxyTarget(env),
      ws: true,
      changeOrigin: true,
    },
  };
  return {
    base: "/",
    plugins: [{
      name: "compress-timeline-model",
      apply: "build",
      generateBundle(_, bundle) {
        // Static hosts often send COLLADA as uncompressed octet-stream.
        for (const asset of Object.values(bundle)) {
          if (asset.type !== "asset" || !asset.fileName.endsWith(".dae")) continue;
          this.emitFile({
            type: "asset",
            fileName: asset.fileName + ".gz",
            source: gzipSync(asset.source, { level: 9 }),
          });
        }
      },
    }],
    server: { proxy },
    preview: { proxy },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rollupOptions: {
        input: { index: "index.html", analytics: "analytics.html" },
      },
    },
  };
});
