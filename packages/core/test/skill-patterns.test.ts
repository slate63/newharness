import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const longest = 30_000;
/** A reply in which the model writes a file, in a program that is killed when it does not end. */
async function reply(skills: Record<string, string[]>, path: string) {
  const run = promisify(execFile)(process.execPath, [join(import.meta.dirname, "skill-patterns-run.ts"), path], { timeout: longest, killSignal: "SIGKILL" });
  // Linux allows no more than 128 KB in one argument.
  run.child.stdin?.end(JSON.stringify(skills));
  const { stdout } = await run;
  return JSON.parse(stdout) as { active: string[]; wrote: boolean[]; offers: string[]; reply: string; took: number };
}

describe("a skill whose file pattern would never end", () => {
  it("does not keep the reply from coming, nor another skill from being offered", async () => {
    const skills = { endless: ["*(a|a)".repeat(30) + "b", "*a".repeat(30) + "b"], notes: ["*.md"] };
    expect(await reply(skills, `/workspace/${"a".repeat(100)}.md`)).toMatchObject({ active: ["endless", "notes"], wrote: [true], offers: ["offer:notes"], reply: "Written." });
  }, longest + 10_000);
  it("does not hold up the others with thousands of slow patterns either", async () => {
    const slow = Array<string>(5_000).fill(`*${"?".repeat(38)}${"{,}".repeat(5)}b`);
    const { took, ...rest } = await reply({ notes: ["*.md"], slow, "slow-too": slow }, `/workspace/${"a".repeat(200)}.md`);
    expect(rest).toEqual({ active: ["notes", "slow", "slow-too"], wrote: [true], offers: ["offer:notes"], reply: "Written." });
    expect(took).toBeLessThan(2_000);
  }, longest + 10_000);
  it("may name more than a hundred ordinary patterns", async () => {
    expect(await reply({ many: [...Array<string>(200).fill("*.csv"), "*.md"] }, "/workspace/a.md")).toMatchObject({ offers: ["offer:many"] });
  }, longest + 10_000);
});
