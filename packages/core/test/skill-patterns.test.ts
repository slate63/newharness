import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const longest = 30_000;
/** A reply in which the model writes a file, in a program that is killed when it does not end. */
async function reply(skills: Record<string, string[]>, path: string) {
  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, "skill-patterns-run.ts"), JSON.stringify(skills), path], { timeout: longest, killSignal: "SIGKILL" });
  return JSON.parse(stdout) as { active: string[]; wrote: boolean[]; offers: string[]; reply: string };
}

describe("a skill whose file pattern would never end", () => {
  it("does not keep the reply from coming, nor another skill from being offered", async () => {
    // Only the first hundred patterns of a skill count.
    const skills = { endless: ["*(a|a)".repeat(30) + "b", "*a".repeat(30) + "b"], "many-patterns": [...Array<string>(100).fill("*.csv"), "*.md"], notes: ["*.md"] };
    expect(await reply(skills, `/workspace/${"a".repeat(100)}.md`)).toEqual({ active: ["endless", "many-patterns", "notes"], wrote: [true], offers: ["offer:notes"], reply: "Written." });
  }, longest + 10_000);
});
