import { defineConfig } from "vitest/config";
import { filesOf, groups } from "./tests/groups.ts";

const configuration = defineConfig({
  test: {
    projects: Object.keys(groups).map((name) => ({
      test: { name, include: filesOf(name), testTimeout: 20_000, globalSetup: "tests/fixtures/one-folder.ts" },
    })),
  },
});
// The tool requires a default export here; the no-default-export rule covers our own modules.
export default configuration;
