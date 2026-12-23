import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Checkpoints } from "./checkpoints.ts";

/** What git and the shell around it answer. */
const ran = vi.hoisted(() => ({ exitCode: 0 as number | null, output: "", timedOut: false, truncated: false }));
vi.mock(import("./programs.ts"), async (original) => ({ ...await original(), runConfined: async () => ran }));

it("says which snapshot was taken, or why there is none", async () => {
  const folder = mkdtempSync(join(tmpdir(), "nh-checkpoints-"));
  const checkpoints = new Checkpoints(folder, join(folder, "store"));
  const answers = (result: Partial<typeof ran>) => { Object.assign(ran, { exitCode: 0, output: "", timedOut: false }, result); return checkpoints.take(); };
  expect(await answers({ output: `${"a".repeat(40)}\n` })).toEqual({ snapshot: "a".repeat(40) });
  expect(await answers({ output: "OVER\n" })).toMatchObject({ missed: "too-large" });
  expect(await answers({ exitCode: 128, output: "fatal: No space left on device\n" })).toEqual({ missed: "failed", reason: "fatal: No space left on device" });
  expect(await answers({ exitCode: null, timedOut: true })).toEqual({ missed: "failed", reason: "it took too long" });
  expect(await answers({ exitCode: 1 })).toEqual({ missed: "failed", reason: "git gave no reason" });
  expect(await answers({ output: "something else" })).toEqual({ missed: "failed", reason: "git named no snapshot" });
  // Putting files back still fails aloud.
  ran.exitCode = 1;
  await expect(checkpoints.restore("a".repeat(40))).rejects.toMatchObject({ code: "unavailable" });
});
