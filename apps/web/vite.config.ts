import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const configuration = defineConfig({
  plugins: [react()],
  // The content policy allows fonts and styles only as files, so nothing may be inlined as a data address.
  build: { target: "es2022", cssTarget: ["chrome123", "firefox120", "safari17.5"], assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  // `pnpm dev:web` talks to a development server; set NEWHARNESS_SERVER when it is not on the usual port.
  server: { proxy: { "/api": { target: process.env["NEWHARNESS_SERVER"] ?? "http://localhost:8080", ws: true } } },
});
export default configuration;
