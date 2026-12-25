import { join } from "node:path";
import { defineConfig } from "vite";
const configuration = defineConfig({ root: import.meta.dirname, build: { ssr: join(import.meta.dirname, "main.ts"), target: "node24", outDir: "dist", rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } } });
export default configuration;
