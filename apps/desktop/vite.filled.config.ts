import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
// TEMPORARY: the app with a stand-in for the connection of this computer. "loose" is the same without the limits and without what the page's side keeps
// back, so that only the checks in the app's own program are left.
const here = import.meta.dirname, tests = join(here, "../../tests/desktop");
const configuration = defineConfig(({ mode }) => {
  const [kind = "", part] = mode.split("-");
  const change = (code: string, from: string, to: string): string => { if (!code.includes(from)) throw new Error(`Not found: ${from}`); return code.replace(from, to); };
  const fill: Plugin = {
    name: "fill", enforce: "pre",
    resolveId: (id, importer) => (id === "./computer.ts" && importer && !importer.includes("tests/desktop") ? join(tests, "filled/computer.ts") : null),
    transform(code, id) {
      if (id.endsWith("/bridge-shapes.ts")) return change(code, '["notify"]', '["notify", "link-folder"]');
      if (kind !== "loose") return null;
      if (id.endsWith("/page-bridge.ts")) return change(code, "now - time < 60_000", "false");
      if (id.endsWith("/page-window.ts")) return change(code, "nodeIntegrationInSubFrames: false", "nodeIntegrationInSubFrames: true");
      if (id.endsWith("/page-preload.ts")) return change(change(code, "!callNames.some((each) => each === name) || !isSmall(args)", "isSmall === undefined || callNames === undefined"), "waiting >= mostWaiting", "waiting < 0 && mostWaiting");
      return null;
    },
  };
  const outDir = join(tests, kind, "dist");
  return part === "main"
    ? { plugins: [fill], build: { ssr: "src/main.ts", target: "node24", outDir, emptyOutDir: true, rolldownOptions: { external: ["electron"], output: { entryFileNames: "main.js" } } } }
    : { plugins: [fill], build: { ssr: "src/page-preload.ts", target: "chrome156", outDir, emptyOutDir: false, rolldownOptions: { external: ["electron"], output: { format: "cjs", entryFileNames: "page-preload.cjs" } } } };
});
export default configuration;
