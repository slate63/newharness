import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FakeModel, type FakeReply, type FakeRequest } from "../../fixtures/fake-model.ts";
import { asked, askOf, headingOf, json, statementsIn } from "../../fixtures/research.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const end of cleanup.splice(0)) end(); });

/** A model that takes everything from what it is shown, and makes up one more fact for each page. */
function careful(request: FakeRequest): FakeReply {
  const text = asked(request), question = /Question: (.*)/.exec(text)?.[1] ?? "";
  switch (askOf(request)) {
    case "plan": return json({ title: "A report", questions: [], parts: [{ text: "All of it", queries: [question] }] });
    case "search": return json({ numbers: [1, 2, 3, 4] });
    case "read": {
      const copied = /<source[^>]*>\n([\s\S]*?)<\/source>/.exec(text)?.[1]?.split(/(?<=[.?])\s+/).find((sentence) => /^[A-Z].{40,}\.$/.test(sentence)) ?? "";
      return json({ facts: [{ part: 1, fact: copied, copied }, { part: 1, fact: "The moon is made of cheese.", copied: "the moon is made of green cheese" }] });
    }
    case "outline": return json({ sections: [{ heading: "What is known", facts: [...text.matchAll(/^(\d+)\. \(part/gm)].map((match) => Number(match[1])) }] });
    case "write": return { text: headingOf(request) && [...text.matchAll(/^- (.*)$/gm)].map((match) => match[1]).join(" ").concat(" There were 4,711 of them.") };
    case "check": return json({ verdicts: statementsIn(request).map((_, index) => ({ number: index + 1, supported: "yes" })) });
    case "gaps": return json({ queries: [] });
    case "rewrite": return json({ sentence: "" });
    case "summary": return { text: "This is what is known." };
    default: return { text: "Hello." };
  }
}
async function run(model: FakeModel): Promise<{ code: number | null; output: string }> {
  const listening = await model.listen(0);
  cleanup.push(() => { listening.closeAllConnections(); listening.close(); });
  const root = join(import.meta.dirname, "../../..");
  const command = spawn(process.execPath, ["tests/conformance/run.ts", "--tier", "research", "--model", "fake-model", "--address", `http://127.0.0.1:${(listening.address() as AddressInfo).port}`], { cwd: root });
  cleanup.push(() => command.kill());
  let output = "";
  for (const stream of [command.stdout, command.stderr]) stream.on("data", (data: Buffer) => { output += data.toString(); });
  return { code: await new Promise((resolve) => { command.once("close", resolve); }), output };
}

it("runs three researches on saved pages and prints what became of their facts and statements", async () => {
  const { code, output } = await run(new FakeModel(careful));
  expect(output).toContain("pass  Answers in the form asked for: 20/20 (floor 20)");
  expect(output).toMatch(/Question +Result +Facts kept +Facts dropped +Statements taken out +Minutes\n/);
  const lines = [...output.matchAll(/^ +(\d) +finished +(\d+) +(\d+) +(\d+) +(\d+\.\d)$/gm)].map((match) => match.slice(1, 5).map(Number));
  expect(lines.map(([question]) => question), output).toEqual([1, 2, 3]);
  // One true and one made-up fact from each page, and one statement with a figure that no page has.
  for (const [, kept, dropped, removed] of lines) { expect(kept).toBeGreaterThanOrEqual(3); expect(dropped).toBe(kept); expect(removed).toBe(1); }
  expect(output).toContain("pass  Research that ends with a report: 3/3 (floor 3)");
  expect(code).toBe(0);
  const folder = /for a person to read: (.*)/.exec(output)?.[1] ?? "";
  for (const number of [1, 2, 3]) expect(readFileSync(join(folder, `${number}.md`), "utf8")).toMatch(/^# A report\n[\s\S]*## Sources/);
}, 120_000);
