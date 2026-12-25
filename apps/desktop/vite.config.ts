import { join } from "node:path";
import { defineConfig, type UserConfig } from "vite";

const preload = (from: string, name: string): UserConfig => ({
  build: { ssr: from, target: "chrome156", outDir: "dist", emptyOutDir: false, rolldownOptions: { external: ["electron"], output: { format: "cjs", entryFileNames: name } } },
});
/** Four builds, one for each kind of place the code runs in. `pnpm build` runs all of them. */
const builds: Record<string, UserConfig> = {
  /** The app's own program as one file of JavaScript. Electron runs it, so only what Electron and Node bring stays outside. */
  production: { build: { ssr: "src/main.ts", target: "node24", outDir: "dist", rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } } },
  /** A window that is sandboxed takes its preload script only in the older form of modules. */
  preload: preload("src/windows/preload.ts", "windows-preload.cjs"),
  "page-preload": preload("src/page-preload.ts", "page-preload.cjs"),
  /** The pages of the app's own windows. */
  windows: {
    root: "src/windows",
    build: { target: "chrome156", outDir: "../../dist/windows", emptyOutDir: true, modulePreload: { polyfill: false }, rolldownOptions: { input: ["address", "connect", "folder", "folders", "question", "key"].map((name) => join(import.meta.dirname, `src/windows/${name}.html`)) } },
  },
};
const configuration = defineConfig(({ mode }) => builds[mode] ?? {});
export default configuration;
