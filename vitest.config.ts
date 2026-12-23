import { defineConfig } from "vitest/config";

const configuration = defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/**/*.test.ts", "apps/**/*.test.ts", "tests/unit/**/*.test.ts"],
          testTimeout: 20_000,
          globalSetup: "tests/fixtures/one-folder.ts",
        },
      },
    ],
  },
});
// The tool requires a default export here; the no-default-export rule covers our own modules.
export default configuration;
