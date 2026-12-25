import { join } from "node:path";
import { defineConfig, type UserConfig } from "vite";

/** Three builds, one for each kind of place the code runs in. `pnpm build` runs all of them. */
const builds: Record<string, UserConfig> = {
  /** The app's own program as one file of JavaScript. Electron runs it, so only what Electron and Node bring stays outside. */
  production: { build: { ssr: "src/main.ts", target: "node24", outDir: "dist", rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } } },
  /** A window that is sandboxed takes its preload script only in the older form of modules. */
  preload: { build: { ssr: "src/windows/preload.ts", target: "chrome156", outDir: "dist", emptyOutDir: false, rolldownOptions: { external: ["electron"], output: { format: "cjs", entryFileNames: "windows-preload.cjs" } } } },
  /** The pages of the app's own windows. */
  windows: {
    root: "src/windows",
    build: { target: "chrome156", outDir: "../../dist/windows", emptyOutDir: true, modulePreload: { polyfill: false }, rolldownOptions: { input: ["address", "connect", "folder", "folders", "question"].map((name) => join(import.meta.dirname, `src/windows/${name}.html`)) } },
  },
};
const configuration = defineConfig(({ mode }) => builds[mode] ?? {});
export default configuration;
