import { defineConfig, devices } from "@playwright/test";

/** One suite against the real server and interface, on a scripted model. NH_BROWSER picks another engine. */
const engines = { chromium: devices["Desktop Chrome"], firefox: devices["Desktop Firefox"], webkit: devices["Desktop Safari"] };
const engine = (process.env.NH_BROWSER ?? "chromium") as keyof typeof engines;
const configuration = defineConfig({
  testDir: ".", reporter: "list", workers: 1, timeout: 45_000, outputDir: "../../test-results/e2e", use: { screenshot: "only-on-failure", actionTimeout: 10_000 },
  projects: [{ name: engine, use: { ...engines[engine] } }],
});
export default configuration;
