import { describe, expect, it } from "vitest";
import type { Fetch, ModelEndpoint } from "../../../packages/runtime/src/index.ts";
import { measurePanel, panelRequests } from "../../conformance/panel.ts";
import { type PanelStandIn, panelReply } from "../../conformance/panel-replies.ts";
import { FakeModel, type FakeReply } from "../../fixtures/fake-model.ts";

const plan = (text: string, more: Partial<PanelStandIn> = {}): PanelStandIn => ({ id: "k3v9q2xa", title: "Plan", type: "markdown", text, known: text, version: 1, ...more });
const lines = (count: number) => Array.from({ length: count }, (_, index) => `Line ${index + 1} of the plan.`).join("\n");

describe("what the stand-in for the side panel answers", () => {
  it("says how often a passage appears, and changes nothing", () => {
    const items = [plan("Tea\nBread\nTea\nJam\nTea")];
    expect(panelReply(items, { action: "edit", id: "k3v9q2xa", old_text: "Tea", new_text: "Milk" })).toBe('old_text appears 3 times in "Plan". Include more of the lines around it.');
    expect(items[0]?.text).toBe("Tea\nBread\nTea\nJam\nTea");
  });
  it("applies a passage that was copied with its line numbers", () => {
    const items = [plan("Tea\nBread\nJam")];
    expect(panelReply(items, { action: "edit", id: "k3v9q2xa", old_text: "2\tBread\n3\tJam", new_text: "2\tRolls\n3\tHoney" })).toMatch(/^Shown to the user as "Plan", id k3v9q2xa, version 2\./);
    expect(items[0]).toMatchObject({ text: "Tea\nRolls\nHoney", version: 2 });
  });
  it("takes no line numbers away when a line has none", () => {
    const items = [plan("Tea\nBread\nJam")];
    expect(panelReply(items, { action: "edit", old_text: "2\tBread\nJam", new_text: "x" })).toContain("was not found");
  });
  it("shows the nearest passage when there is no exact one", () => {
    expect(panelReply([plan("Tea\nThe budget is 900 euros.\nJam")], { action: "edit", old_text: "The budget is 800 euros.", new_text: "x" }))
      .toBe('old_text was not found in "Plan". The nearest passage is:\n1\tTea\n2\tThe budget is 900 euros.\n3\tJam\nCopy the text exactly, without the line numbers.');
  });
  it("puts new text in as it is, also with signs that mean something in a replacement", () => {
    const items = [plan("It costs 5.")];
    panelReply(items, { action: "edit", old_text: "5", new_text: "$& $1" });
    expect(items[0]?.text).toBe("It costs $& $1.");
  });
  it("lists the ids and titles for an id it does not know", () => {
    const items = [plan("a"), plan("b", { id: "m4w8r3yb", title: "Budget" })];
    for (const action of ["edit", "update", "read"]) {
      expect(panelReply(items, { action, id: "nothing", content: "x", old_text: "a", new_text: "b" })).toBe(`Say which item to ${action}. The items are: k3v9q2xa "Plan", m4w8r3yb "Budget".`);
    }
    expect(panelReply(items, { action: "read", title: "Budget" })).toBe("1\tb");
    expect(panelReply([], { action: "read" })).toBe("There is nothing to read yet. Use action create.");
  });

  it("replaces the passage the user pointed at when old_text is left out", () => {
    const text = "Tea\nBread\nTea";
    const items = [plan(text, { pointed: { from: 10, text: "Tea" } })];
    panelReply(items, { action: "edit", new_text: "Milk" });
    expect(items[0]?.text).toBe("Tea\nBread\nMilk");
    expect(panelReply(items, { action: "edit", new_text: "Water" })).toBe("The passage the user pointed at has changed. Give old_text.");
    expect(panelReply([plan(text)], { action: "edit", new_text: "Milk" })).toBe("Give old_text: a passage copied exactly.");
  });
  it("refuses once to write over a change the model does not know", () => {
    const items = [plan("Tea\nMilk", { known: "Tea\nBread", version: 2 })];
    const refusal = panelReply(items, { action: "update", content: "Only jam" });
    expect(refusal).toMatch(/^The user changed "Plan" meanwhile:\n[\s\S]*-Bread[\s\S]*\+Milk[\s\S]*\nKeep their change, and call again\.$/);
    expect(items[0]?.text).toBe("Tea\nMilk");
    expect(panelReply(items, { action: "update", content: "Only jam" })).toContain("version 3");
    const branch = panelReply([plan("Milk", { known: "Bread", branch: true })], { action: "update", content: "Only jam" });
    expect(branch).toMatch(/^"Plan" was changed on another branch meanwhile:\n[\s\S]*\nCall again with what should stay\.$/);
  });
  it("says when a rewritten item became much shorter", () => {
    expect(panelReply([plan("a".repeat(9800))], { action: "update", content: "b".repeat(1200) })).toContain("It is now 1,200 characters, before 9,800. Put back with edit what was left out by mistake.");
    expect(panelReply([plan("a".repeat(2000))], { action: "update", content: "b" })).not.toContain("It is now");
    expect(panelReply([plan("a".repeat(9800))], { action: "update", content: "b".repeat(4900) })).not.toContain("It is now");
  });
  it("reads in parts and says where to go on", () => {
    const first = panelReply([plan(lines(600))], { action: "read" });
    const next = Number(/\n\[Lines 1 to \d+ of 600\. Continue with start: (\d+)\.\]$/.exec(first)?.[1]);
    expect(first.startsWith("1\tLine 1 of the plan.\n2\t")).toBe(true);
    expect(panelReply([plan(lines(600))], { action: "read", start: next }).startsWith(`${next}\tLine ${next} of the plan.\n`)).toBe(true);
    expect(panelReply([plan("Tea\nJam\n")], { action: "read" })).toBe("1\tTea\n2\tJam");
    expect(panelReply([plan("Tea\nJam")], { action: "read", start: 9 })).toBe('"Plan" has only 2 lines.');
  });

  it("names what is wrong in a sheet, at most five times, and what it can be downloaded as", () => {
    const content = 'Item,Paid [number],Due [date],Done [yes/no]\nTent,1,2027-01-01,no\n"Pot, large",2,2027-01-01,no\nCup,3,2027-01-01,no\nMap,4,2027-01-01,no\nRope,5,2027-01-01,no\nSoap, soft,6,2027-01-01,no';
    const answer = panelReply([], { action: "create", type: "sheet", title: "Packing", content });
    expect(answer).toContain("\nRow 7 has 5 cells, the header has 4. Put text with a comma in double quotes.\n");
    expect(answer).not.toContain("Row 3");
    expect(answer).toMatch(/The user can download it as Excel or CSV\.$/);
    const bad = panelReply([], { action: "create", type: "sheet", title: "Bad", content: `a,b\n${"1,2,3\n".repeat(9)}` });
    expect(bad.split("\n").slice(1, -1)).toEqual([2, 3, 4].map((row) => `Row ${row} has 3 cells, the header has 2. Put text with a comma in double quotes.`).concat("6 more rows do not have as many cells as the header."));
  });
  it("names a slide with too many bullets, and what slides and documents can be downloaded as", () => {
    const content = `# One\n\n- a\n\n---\n\n# Two\n\n${"- a\n".repeat(11)}`;
    const answer = panelReply([], { action: "create", type: "slides", title: "Talk", content });
    expect(answer).toContain("Slide 2 has 11 bullets. Split it: more than 7 are hard to read.");
    expect(answer).toContain("The user can download it as PowerPoint or PDF.");
    expect(panelReply([], { action: "create", type: "markdown", title: "Plan", content: "x" })).toContain("The user can download it as Word or PDF.");
    expect(panelReply([], { action: "create", type: "code", title: "a.ts", content: "x" })).not.toContain("download");
  });
  it("says which argument is missing", () => {
    expect(panelReply([], { action: "create", type: "markdown" })).toBe("Give content: the whole text.");
    expect(panelReply([], { action: "create", content: "x" })).toMatch(/^Give a type: /);
    expect(panelReply([plan("Tea")], { action: "edit", old_text: "Tea" })).toMatch(/^Give new_text: /);
  });
});

describe("the requests put to a model", () => {
  const count = (action: string) => panelRequests.filter((request) => request.action === action).length;
  it("are sixty, over three sizes of item", () => {
    expect([count("create"), count("edit"), count("update"), count("read")]).toEqual([20, 25, 10, 5]);
    for (const action of ["create", "edit", "update", "read"]) {
      expect(new Set(panelRequests.filter((request) => request.action === action).map((request) => request.item.text.split("\n").length))).toEqual(new Set([40, 200, 600]));
    }
  });
  it("can all be answered with one call", () => {
    for (const { action, item, call, after } of panelRequests) {
      if (action !== "edit") continue;
      const items = [structuredClone(item)];
      panelReply(items, call);
      expect(items[0]?.text).toBe(after);
      expect(after).not.toBe(item.text);
    }
  });
});

/** A scripted model in this process, so nothing is sent anywhere. `answer` gets the request it is asked and how often it was asked that. */
async function measured(answer: (request: (typeof panelRequests)[number], turn: number) => FakeReply) {
  const asked = new Map<number, number>();
  // The seed is the number of the request, from 1.
  const model = new FakeModel((request) => {
    const index = (request as unknown as { seed: number }).seed - 1;
    const turn = asked.get(index) ?? 0;
    asked.set(index, turn + 1);
    return answer(panelRequests[index] as (typeof panelRequests)[number], turn);
  });
  const endpoint: ModelEndpoint = { kind: "llamacpp", baseUrl: "http://fake", model: "fake-model", fetch: model.fetch as Fetch };
  const printed: string[] = [];
  const result = await measurePanel(endpoint, (line) => printed.push(line));
  return { ...result, printed, model };
}
const panelCall = (args: unknown): FakeReply => ({ calls: [{ name: "panel", args }] });

describe("measuring how a model uses the side panel", () => {
  it("passes a model that does what it is asked", async () => {
    const { ok, rows, printed, model } = await measured((request) => panelCall(request.call));
    expect(rows.map(({ passed, of, floor }) => [passed, of, floor])).toEqual([[60, 60, 54], [25, 25, 19], [25, 25, 23]]);
    expect(ok).toBe(true);
    expect(printed.some((line) => line.startsWith("FAIL"))).toBe(false);
    expect(model.requests).toHaveLength(60);
  });
  it("counts an edit that was put right after the answer, and shows the call that failed", async () => {
    const { ok, rows, printed } = await measured((request, turn) => panelCall(request.action === "edit" && turn === 0 ? { ...request.call, old_text: "not in there" } : request.call));
    expect(rows.map((row) => row.passed)).toEqual([60, 0, 25]);
    expect(ok).toBe(false);
    expect(printed.filter((line) => line.includes("not in there"))).toHaveLength(25);
  });
  it("fails a model that writes everything anew, makes no call, or changes the wrong thing", async () => {
    const { rows, printed } = await measured((request) => {
      if (request.action === "create") return { text: "Here it is." };
      if (request.action === "edit") return panelCall({ ...request.call, new_text: "something else" });
      return panelCall({ action: "update", content: "All new" });
    });
    expect(rows.map((row) => row.passed)).toEqual([35, 0, 0]);
    expect(printed.join("\n")).toContain("no call: Here it is.");
  });
  it("does not count reading first as the right action for a change, but lets the change follow", async () => {
    const { rows } = await measured((request, turn) => panelCall(request.action === "edit" && turn === 0 ? { action: "read" } : request.call));
    expect(rows.map((row) => row.passed)).toEqual([35, 25, 25]);
    expect(rows[0]?.note).toContain("25 read the item first");
  });
  it("counts a request the model program refuses as failed, and goes on", async () => {
    const { rows, printed } = await measured((request) => (request.item.text.split("\n").length === 600 ? { error: { status: 400, message: "the request exceeds the context size" } } : panelCall(request.call)));
    expect(rows[0]?.passed).toBeLessThan(60);
    expect(rows[0]?.passed).toBeGreaterThan(30);
    expect(printed.join("\n")).toContain("exceeds the context size");
  });
  it("gives no shares when the model program refuses everything, as with a wrong name", async () => {
    await expect(measured(() => ({ error: { status: 404, message: "no such model" } }))).rejects.toThrow("The model program refused every request: no such model");
  });
});
