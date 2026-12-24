import { defineConfig } from "vitest/config";
import { filesOf, groups } from "./tests/groups.ts";

const configuration = defineConfig({
  test: {
    // Without this one processor is left free, which is a quarter of GitHub's machines. The tests wait more than they compute.
    maxWorkers: "100%",
    projects: Object.keys(groups).map((name) => ({
      // A check that is asked again and again gives up after a second by itself, which a busy machine can need for one step.
      test: { name, include: filesOf(name), testTimeout: 20_000, globalSetup: "tests/fixtures/one-folder.ts", expect: { poll: { timeout: 10_000 } } },
    })),
  },
});
// The tool requires a default export here; the no-default-export rule covers our own modules.
export default configuration;
