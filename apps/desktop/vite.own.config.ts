import { join } from "node:path";
import { defineConfig } from "vite";
// TEMPORARY: builds tests/desktop/own, taken out again.
const root = join(import.meta.dirname, "../../tests/desktop/own");
const configuration = defineConfig({ root, build: { ssr: join(root, "main.ts"), target: "node24", outDir: "dist", rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } } });
export default configuration;
