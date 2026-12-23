import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * The page waits for the theme's script before it draws. As a file among the assets, named after its content, the service worker can keep it;
 * otherwise a page opened far from the server would stay white until the browser gives up asking for it.
 */
const theme = readFileSync(new URL("public/theme.js", import.meta.url), "utf8");
const themeFile = `assets/theme-${createHash("sha256").update(theme).digest("hex").slice(0, 8)}.js`;
const themeAsset: Plugin = {
  name: "theme-asset", apply: "build",
  generateBundle() { this.emitFile({ type: "asset", fileName: themeFile, source: theme }); },
  transformIndexHtml: (html) => html.replace('src="/theme.js"', `src="/${themeFile}"`),
};

const configuration = defineConfig({
  plugins: [react(), themeAsset],
  // The content policy allows fonts and styles only as files, so nothing may be inlined as a data address.
  build: { target: "es2022", cssTarget: ["chrome123", "firefox120", "safari17.5"], assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  // `pnpm dev:web` talks to a development server; set NEWHARNESS_SERVER when it is not on the usual port.
  server: { proxy: { "/api": { target: process.env["NEWHARNESS_SERVER"] ?? "http://localhost:8080", ws: true } } },
});
export default configuration;
