import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

/**
 * The service worker, one plain script at a fixed address. It is built after the interface, because it carries the mark of its version:
 * the page names its files, and their names change with their content.
 *
 * With `--mode remove` the script is the one that removes a worker, for a release that has to take back a broken one.
 */
const configuration = defineConfig(({ mode }) => ({
  publicDir: false,
  define: { __BUILD__: JSON.stringify(createHash("sha256").update(readFileSync(new URL("dist/index.html", import.meta.url))).digest("hex").slice(0, 12)) },
  build: {
    outDir: "dist", emptyOutDir: false, target: "es2022", modulePreload: false,
    rollupOptions: { input: mode === "remove" ? "src/worker/remove.ts" : "src/worker/main.ts", output: { format: "iife" as const, entryFileNames: "sw.js" } },
  },
}));
export default configuration;
