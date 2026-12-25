import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

/** Libraries a model-written page may load by name, as single classic scripts. */
const libraries = { "chart.js": "chart.js/dist/chart.umd.min.js", "d3.js": "d3/dist/d3.min.js" };
const pageLibraries: Plugin = {
  name: "page-libraries",
  generateBundle() {
    for (const [fileName, path] of Object.entries(libraries)) {
      const source = readFileSync(new URL(`./node_modules/${path}`, import.meta.url), "utf8").replace(/\n?\/\/# sourceMappingURL=.*$/m, "");
      this.emitFile({ type: "asset", fileName, source });
    }
  },
};

/**
 * What runs inside the side panel's isolated frame. A separate build, because the frame may load scripts only from
 * /panel-lib/ and must not share a chunk with the interface.
 */
const configuration = defineConfig({
  base: "./", publicDir: false, plugins: [pageLibraries],
  build: {
    outDir: "dist/panel-lib", emptyOutDir: true, target: "es2022", cssTarget: ["chrome123", "firefox120", "safari17.5"], assetsInlineLimit: 0, chunkSizeWarningLimit: 900, cssCodeSplit: false, modulePreload: { polyfill: false },
    rollupOptions: {
      input: { viewer: "src/viewer/main.ts", point: "src/viewer/point.ts", "page-storage": "src/viewer/page-storage.ts", preview: "src/viewer/preview.ts" },
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: (asset) => (asset.names[0]?.endsWith(".css") ? "viewer.css" : "assets/[name]-[hash][extname]") },
    },
  },
});
export default configuration;
