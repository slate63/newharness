import { defineConfig, type Plugin } from "vite";

/** Only for a command of just-bash that needs a browser and is not offered. */
const withoutTurndown: Plugin = { name: "without-turndown", enforce: "pre", resolveId: (id) => (id === "turndown" ? "\0nothing" : null), load: (id) => (id === "\0nothing" ? "export default undefined;" : null) };

/** One file for Deno, which may read nothing outside the folder it lies in. What Deno brings itself stays outside. */
const configuration = defineConfig({
  publicDir: false,
  plugins: [withoutTurndown],
  // A library looks for this as soon as it is loaded, and reading the environment is refused.
  define: { "process.env.IGNORE_TEST_WIN32": "undefined" },
  build: {
    outDir: "dist", emptyOutDir: true, target: "es2024", minify: false, modulePreload: false, chunkSizeWarningLimit: 6000,
    lib: { entry: "src/main.ts", formats: ["es"], fileName: () => "engine.js" },
    rollupOptions: { external: /^node:/, output: { codeSplitting: false } },
  },
});
export default configuration;
