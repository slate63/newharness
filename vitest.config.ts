import { defineConfig } from "vitest/config";
import { ShardsByTime } from "./tests/shards.ts";

/** The core tests: decision record 0051 says what belongs to them. The security tests have a configuration of their own in tests/security. */
const configuration = defineConfig({
  test: {
    // Without this one processor is left free, which is a quarter of GitHub's machines. The tests wait more than they compute.
    maxWorkers: "100%",
    include: ["{packages,apps}/**/*.test.{ts,tsx}", "tests/unit/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
    // A check that is asked again and again gives up after a second by itself, which a busy machine can need for one step.
    testTimeout: 20_000, globalSetup: "tests/fixtures/one-folder.ts", expect: { poll: { timeout: 10_000 } },
    // A file is given a tag in a comment at its top: @module-tag slow. CONTRIBUTING.md says which one belongs where.
    tags: [
      { name: "slow", description: "Needs a real server, database, connection or many files. Runs before a merge, not on every push of a draft." },
      { name: "quarantine", description: "Fails now and then for no reason in the code. Runs every night only, until it is repaired." },
    ],
    // What tests read from the disk and do not import, so that `--changed` cannot see who uses it.
    forceRerunTriggers: ["**/package.json", "**/{vitest,vite}.config.*", "skills/**", "tests/fixtures/skills/**", "tests/fixtures/**/*.json"],
    sequence: { sequencer: ShardsByTime },
  },
});
// The tool requires a default export here; the no-default-export rule covers our own modules.
export default configuration;
