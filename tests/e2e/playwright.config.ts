import { defineConfig, devices } from "@playwright/test";
import { browserGroups } from "../groups.ts";

/** One suite against the real server and interface, on a scripted model. NH_BROWSER picks another engine. */
const engines = { chromium: devices["Desktop Chrome"], firefox: devices["Desktop Firefox"], webkit: devices["Desktop Safari"] };
const engine = (process.env.NH_BROWSER ?? "chromium") as keyof typeof engines;
const configuration = defineConfig({
  // Three files at once: each test has a server and a browser page of its own, and GitHub's machines have four processors.
  testDir: ".", reporter: "list", workers: 3, timeout: 45_000, outputDir: "../../test-results/e2e", use: { screenshot: "only-on-failure", actionTimeout: 10_000,
    // The service worker answers for the app's files itself, and a test that holds back or changes one would not see it. worker.spec.ts lets it in.
    serviceWorkers: "block" },
  projects: Object.entries(browserGroups).map(([name, { files }]) => ({ name, testMatch: files.map((file) => `${file}.spec.ts`), use: { ...engines[engine] } })),
});
export default configuration;
