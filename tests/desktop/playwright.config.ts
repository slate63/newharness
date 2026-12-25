import { defineConfig } from "@playwright/test";
// TEMPORARY: proofs on GitHub, taken out again.
const configuration = defineConfig({ testDir: ".", testMatch: "*.spec.ts", reporter: "list", workers: 1, timeout: 120_000, outputDir: "../../test-results/desktop", use: { actionTimeout: 15_000 } });
export default configuration;
