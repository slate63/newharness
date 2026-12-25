import { defineConfig } from "vite";

/** The app's own program as one file of JavaScript. Electron runs it, so only what Electron and Node bring stays outside. */
const configuration = defineConfig({
  build: { ssr: "src/main.ts", target: "node24", outDir: "dist", rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } },
});
export default configuration;
