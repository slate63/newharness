import { defineConfig, devices } from "@playwright/test";

const configuration = defineConfig({
  testDir: ".", reporter: "list", fullyParallel: false, workers: 1, outputDir: "../../test-results/proofs",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], launchOptions: { args: ["--host-resolver-rules=MAP nas.local localhost"] } } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
export default configuration;
