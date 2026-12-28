import { describe, expect, it } from "vitest";
import { hashBrief, readBrief } from "../../../packages/core/src/factory/brief.ts";
import { hasEnded, isBuilding, mayFollow } from "../../../packages/core/src/factory/states.ts";
import { Brief, factoryAccess, LineSettings, OrderState } from "../../../packages/protocol/src/areas/factory.ts";

const allowed: Record<OrderState, OrderState[]> = {
  brief: ["approve", "stopped", "turned-down"], approve: ["waiting", "turned-down"], waiting: ["reproduce", "stopped", "turned-down"],
  reproduce: ["repair", "stopped", "turned-down"], repair: ["clean", "stopped", "turned-down"], clean: ["ready", "repair", "stopped", "turned-down"],
  review: [], ready: ["stopped", "turned-down"], open: [], merged: [], "turned-down": [], stopped: ["turned-down"],
};
const states = OrderState.options;

describe("the states of a work order", () => {
  it.each(states.flatMap((from) => states.map((to) => ({ from, to, may: allowed[from].includes(to) }))))("from $from to $to: $may", ({ from, to, may }) => {
    expect(mayFollow(from, to)).toBe(may);
  });
  it("count as building only in the three steps that work in a copy, and while nothing is asked", () => {
    expect(states.filter((state) => isBuilding({ state, asks: null }))).toEqual(["reproduce", "repair", "clean"]);
    expect(states.filter((state) => isBuilding({ state, asks: { kind: "cannot-now", text: "Busy." } }))).toEqual([]);
  });
  it("end only where nothing can follow: a stopped order still waits for the person", () => {
    expect(states.filter(hasEnded)).toEqual(["merged", "turned-down"]);
  });
});

describe("what a line and a brief may hold", () => {
  const brief = (statements: number) => ({ happens: "a", should: "b", show: "c", files: ["src/a.ts"], statements: Array.from({ length: statements }, (_, n) => `Statement ${n}`), outOfScope: "" });
  it("is two to five statements for a brief", () => {
    expect([1, 2, 5, 6].map((count) => Brief.safeParse(brief(count)).success)).toEqual([false, true, true, false]);
  });
  const settings = (checks: number) => ({
    checks: Array.from({ length: checks }, (_, n) => ({ name: `Check ${n}`, command: "true", minutes: 1 })), tests: { all: "test {report}", one: "test {file} {report}", minutes: 5 },
    testFiles: ["**/*.test.ts"], locked: [], limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
  });
  it("is at most eight checks for a line", () => {
    expect([0, 8, 9].map((count) => LineSettings.safeParse(settings(count)).success)).toEqual([true, true, false]);
  });
});

describe("the brief in an answer of the model", () => {
  const parts = {
    "What happens": "The total is one too low.", "What should happen": "It is the sum of all jobs.", "How to show it": "Run this:\n\n```sh\n# with two jobs\nnode total.mjs\n```",
    Files: "- `src/total.ts`: it adds\n- /workspace/src/list.ts", "Must hold afterwards": "- Two jobs of 1 give 2.\n- No job gives 0,\n  and not nothing.", "Out of scope": "How the list looks.",
  };
  const answer = (change: Partial<Record<keyof typeof parts, string | undefined>> = {}) =>
    Object.entries({ ...parts, ...change }).flatMap(([name, text]) => (text === undefined ? [] : [`## ${name}\n${text}`])).join("\n\n");
  const brief: Brief = {
    happens: parts["What happens"], should: parts["What should happen"], show: parts["How to show it"], files: ["src/total.ts", "src/list.ts"],
    statements: ["Two jobs of 1 give 2.", "No job gives 0, and not nothing."], outOfScope: parts["Out of scope"],
  };
  const items = (count: number) => Array.from({ length: count }, (_, n) => `- Statement ${n}`).join("\n");

  it("is read with all its parts, however the headings are written", () => {
    expect(readBrief(answer())).toEqual({ brief });
    expect(readBrief(`Here it is.\n\n${answer()}`)).toEqual({ brief });
    expect(readBrief(answer().replace("## What happens", "**WHAT HAPPENS:**").replace("## Files", "### **files**").replace("## Out of scope", "# Out Of Scope:"))).toEqual({ brief });
    expect(Brief.safeParse(brief).success).toBe(true);
  });
  it.each<[string, Parameters<typeof answer>[0], string[]]>([
    ["a part that is not there", { "Must hold afterwards": undefined }, ["Must hold afterwards"]], ["two parts that are empty", { "What happens": " ", Files: "" }, ["What happens", "Files"]],
    ["one statement", { "Must hold afterwards": items(1) }, ["Must hold afterwards"]], ["six statements", { "Must hold afterwards": items(6) }, ["Must hold afterwards"]],
    ["a part that is too long", { "Out of scope": "a".repeat(20_001) }, ["Out of scope"]],
  ])("lacks %s", (_, change, missing) => {
    expect(readBrief(answer(change))).toEqual({ missing });
  });
  it("lacks everything when the answer is something else", () => {
    expect(readBrief("I could not find it.")).toEqual({ missing: Object.keys(parts) });
  });
  it.each([
    ["**NOT A BUG:** works as meant", "Not a bug: works as meant"], ["I looked.\n\n## Too large:\nIt needs 30 files.", "Too large: It needs 30 files."], ["NOT A BUG", "Not a bug: The model gave no reason."],
    ["NOT A BUG - works as meant", "Not a bug: works as meant"], ["**Too large** \u2014 it needs 30 files.", "Too large: it needs 30 files."], ["Too large\u2013it needs 30 files.", "Too large: it needs 30 files."], ["Not a bug. It works as meant.", "Not a bug: It works as meant."],
  ])("is none, with the reason, for %j", (text, no) => {
    expect(readBrief(text)).toEqual({ no });
  });
  it.each(["Not a bugfix.", "Too large-scale to say.", "Not a bug in list.ts only."])("is not refused by %j", (text) => {
    expect(readBrief(`${text}\n\n${answer()}`)).toEqual({ brief });
  });
  it.each([
    ["backticks", "```md\n## Files\n- other.ts\n```"], ["tildes around backticks", "~~~\n```\n## Files\n~~~"], ["a longer fence", "````\n```\n## Files\n```\n## Out of scope\n````"], ["a fence in a list", "- ```\n  ## Files\n  ```"],
  ])("has no heading inside %s", (_, code) => {
    expect(readBrief(answer({ "How to show it": code }))).toEqual({ brief: { ...brief, show: code } });
  });
  it("keeps its headings behind a code fence that is never closed", () => {
    const show = "```sh\nnode total.mjs";
    expect(readBrief(answer({ "How to show it": show }))).toEqual({ brief: { ...brief, show } });
  });
  it("is read when all of it stands in a code block", () => {
    for (const before of ["```markdown\n", "Here it is:\n\n```\n"]) expect(readBrief(`${before}${answer()}\n\`\`\`\n`)).toEqual({ brief });
  });
  it("names only the paths of its files, whatever is said about them", () => {
    expect(readBrief(answer({ Files: "- src/total.ts: it adds\n- ./src/list.ts (shows: them)\n- src/a-b.ts - it adds\n- src/c.ts \u2014 it shows\n- app/(home)/page.tsx\n- `docs/a (b).md` (old)" }))).toEqual({ brief: { ...brief, files: ["src/total.ts", "src/list.ts", "src/a-b.ts", "src/c.ts", "app/(home)/page.tsx", "docs/a (b).md"] } });
  });
  it("is there also when a part of it begins with the words for none", () => {
    expect(readBrief(answer({ "What happens": "Not a bug: this is what the page says." }))).toMatchObject({ brief: { happens: "Not a bug: this is what the page says." } });
  });
  it("counts more than the words for none before it when it is whole", () => {
    expect(readBrief(`Not a bug: at first sight.\n\n${answer()}`)).toEqual({ brief });
    expect(readBrief(`Not a bug: it is meant.\n\n${answer({ Files: undefined })}`)).toMatchObject({ no: expect.stringContaining("Not a bug: it is meant.") });
  });
  it("holds nothing that a person cannot see", () => {
    expect(readBrief(answer({ "Out of scope": "How\u200b the \u202elist looks.\u0007" }))).toEqual({ brief });
  });
  it("has another hash after any change, and the same whatever the order of its fields", () => {
    const changes: Partial<Brief>[] = [{ happens: "x" }, { should: "x" }, { show: "x" }, { files: ["src/total.ts"] }, { statements: [...brief.statements].reverse() }, { outOfScope: "" }];
    expect(new Set([brief, ...changes.map((change) => ({ ...brief, ...change }))].map(hashBrief)).size).toBe(7);
    expect(hashBrief(Object.fromEntries(Object.entries(brief).reverse()) as Brief)).toBe(hashBrief(brief));
  });
});

it("lets an API key read lines and orders and create an order, and nothing else", () => {
  const having = (access: string) => Object.entries(factoryAccess).filter(([, its]) => its === access).map(([method]) => method).toSorted();
  expect(having("read")).toEqual(["factory.lines", "factory.order", "factory.orders"]);
  expect(having("change")).toEqual(["factory.create"]);
  expect(having("browser")).toHaveLength(Object.keys(factoryAccess).length - 4);
});
