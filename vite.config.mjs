import { defineConfig, loadEnv } from "vite";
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
