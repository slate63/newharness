import type { PanelItem, PanelType } from "@newharness/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeReply } from "../../../../tests/fixtures/fake-model.ts";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import { tokensFor } from "../conversation/tokens.ts";
import { markWebText } from "../conversation/web-text.ts";
import { UserError } from "../errors.ts";
import { tellNews } from "../items/news.ts";
import { type Marks, Panel } from "../panel/panel.ts";
import { panelTool } from "./panel.ts";
import { type Tool, toolDefinition } from "./tool.ts";

let h: Awaited<ReturnType<typeof createHarness>>;
let panel: Panel;
let tool: Tool;
let id: string;
let news: boolean;
let told: PanelItem[];
beforeEach(async () => {
  panel = new Panel();
  panel.holdsOutside = panel.holdsWeb = () => false;
  news = false;
  told = [];
  h = await createHarness(undefined, { tools: () => [tool], atTurn: async (space, conversation, _own, append) => { if (news) tellNews({ engine: h.engine, panel }, space, conversation.id, append); } });
  panel.markWeb = (space, conversationId) => markWebText(h, space, conversationId);
  tool = panelTool(h.spaces, panel, (_userId, item) => told.push(item));
  id = h.create().id;
});

/** Has the model make these calls, one in each step, and gives the last result. A function is called just before its call is sent. */
async function call(...steps: (Record<string, unknown> | (() => Record<string, unknown>))[]) {
  const left = [...steps];
  h.model.script = (): FakeReply => { const next = left.shift(); return next ? { calls: [{ name: "panel", args: typeof next === "function" ? next() : next }] } : { text: "Fine." }; };
  await h.say(id, "go");
  const last = h.ada.storeFor(id).path(id).findLast((event) => event.kind === "tool");
  if (last?.kind !== "tool") throw new Error("no result");
  return { ...last.body, detail: (last.body.detail ?? {}) as Record<string, unknown> };
}
const add = (content: string, marks: Marks = {}, title = "Plan", type: PanelType = "markdown") => panel.create(h.ada, id, { type, title, content, language: "" }, "user", marks);
const save = (item: { id: string }, content: string) => panel.save(h.ada, id, item.id, panel.content(h.ada, id, item.id).hash, { content });
const text = (item: { id: string }) => panel.content(h.ada, id, item.id).content;
const versions = (item: { id: string }) => panel.get(h.ada, id, item.id).versions.length;
const only = () => panel.list(h.ada, id)[0] as PanelItem;
const lines = (count: number, word = "line") => Array.from({ length: count }, (_, index) => `${word} ${index + 1}`).join("\n");
const shown = (item: { id: string }, version: number, title = "Plan") => `Shown to the user as "${title}", id ${item.id}, version ${version}. Do not repeat its content in your reply.`;

it("is defined in 480 tokens, and promises nothing that pages cannot do yet", () => {
  const definition = JSON.stringify(toolDefinition(tool));
  expect(tokensFor(definition.length)).toBe(480);
  expect(definition).not.toContain("localStorage");
});

describe("creating", () => {
  it.each([["markdown", "Word or PDF"], ["sheet", "Excel or CSV"], ["slides", "PowerPoint or PDF"]])("says what a new item of the type %s can be downloaded as", async (type, as) => {
    const { text: answer, detail } = await call({ action: "create", type, title: " Plan ", content: "# a" });
    expect(answer.split("\n").at(0)).toBe(shown(only(), 1));
    expect(answer.split("\n").at(-1)).toBe(`The user can download it as ${as}.`);
    expect(detail).toEqual({ itemId: only().id, version: 1, title: "Plan", type });
    expect(told.map((item) => item.id)).toEqual([only().id]);
  });
  it("names what is wrong in a sheet and too much on a slide, in at most five lines", async () => {
    const sheet = 'Item,Paid [number],Due [date],Done [yes/no]\nTent,1,2027-01-01,no\n"Pot, large",2,2027-01-01,no\nCup,3,2027-01-01,no\nMap,4,2027-01-01,no\nRope,5,2027-01-01,no\nSoap, soft,6,2027-01-01,no';
    expect((await call({ action: "create", type: "sheet", content: sheet })).text.split("\n").slice(1)).toEqual(["Row 7 has 5 cells, the header has 4. Put text with a comma in double quotes.", ...["Paid", "Due", "Done"].map((name) => expect.stringContaining(`"${name}"`)), "The user can download it as Excel or CSV."]);
    const slide = `# One\n\n${"- a\n".repeat(11)}`;
    const crowded = (await call({ action: "create", type: "slides", title: "Talk", content: Array.from({ length: 9 }, () => slide).join("\n---\n\n") })).text.split("\n").slice(1, -1);
    expect(crowded).toHaveLength(5);
    expect(crowded[3]).toBe("Slide 4 has 11 bullets. Split it: more than 7 are hard to read.");
  });
  it("answers why there is no room, and makes no item", async () => {
    panel.ensureRoom = async () => { throw new UserError("refused", "Your storage is full."); };
    expect(await call({ action: "create", type: "code", content: "x" })).toMatchObject({ ok: false, text: "Your storage is full." });
    expect(panel.list(h.ada, id)).toEqual([]);
  });
});

it("asks for room for what each change writes, and gives it back also when nothing was written", async () => {
  const asked: number[] = [];
  let held = 0;
  panel.ensureRoom = async (_userId, bytes) => { asked.push(bytes); held++; return () => { held--; }; };
  await call({ action: "create", type: "code", content: "äb" }, { action: "update", content: "abcd" }, { action: "edit", old_text: "b", new_text: "xy" }, { action: "edit", old_text: "none", new_text: "" }, { action: "read" });
  // Reading asks for none. An edit asks for the text there is and the new passage.
  expect([asked, held]).toEqual([[3, 4, 6, 5], 0]);
});

it("says what is missing, and which items there are", async () => {
  expect(await call({ action: "read" })).toMatchObject({ ok: false, text: "There is nothing to read yet. Use action create." });
  expect((await call({ action: "create", content: "x" })).text).toBe("Give a type: markdown, sheet, slides, code, html, svg or diagram.");
  expect((await call({ action: "create", type: "code" })).text).toBe("Give content: the whole text.");
  const plan = add("Tea");
  expect((await call({ action: "update", old_text: "Tea", new_text: "Milk" })).text).toBe("Give content: the whole text.");
  expect((await call({ action: "edit", old_text: "Tea" })).text).toMatch(/^Give new_text: /);
  expect((await call({ action: "edit", new_text: "Milk" })).text).toBe("Give old_text: a passage copied exactly.");
  const other = add("x", {}, 'My "list"');
  const answer = await call({ action: "edit", id: "none", old_text: "Tea", new_text: "Milk" });
  expect(answer).toMatchObject({ ok: false, text: `Say which item to edit. The items are: ${other.id} "My 'list'", ${plan.id} "Plan".` });
  // By the title as it was told, which is not quite the one it has.
  expect((await call({ action: "read", title: "My 'list'" })).text).toBe("1\tx");
  expect([text(plan), told]).toEqual(["Tea", []]);
});

describe("editing", () => {
  it("changes one passage of the newest text and keeps the rest", async () => {
    const plan = add("Tea\nBread\nJam");
    expect(await call({ action: "edit", old_text: "Bread", new_text: "$& Rolls" })).toMatchObject({ ok: true, summary: 'changed "Plan"', detail: { itemId: plan.id, version: 2 } });
    expect(text(plan)).toBe("Tea\n$& Rolls\nJam");
    expect((await call({ action: "edit", old_text: "2\t$& Rolls\n3\tJam", new_text: "2\tHoney" })).ok).toBe(true);
    expect(text(plan)).toBe("Tea\nHoney");
  });
  it("never guesses which passage is meant", async () => {
    const plan = add("Tea\nThe budget is 900 euros.\nTea\nJam\nTea");
    expect(await call({ action: "edit", old_text: "Tea", new_text: "x" })).toMatchObject({ ok: false, text: 'old_text appears 3 times in "Plan". Include more of the lines around it.' });
    const { ok, text: answer, detail } = await call({ action: "edit", old_text: "The budget is 800 euros.", new_text: "x" });
    expect([ok, answer]).toEqual([false, 'old_text was not found in "Plan". The nearest passage is:\n1\tTea\n2\tThe budget is 900 euros.\n3\tTea\n4\tJam\nCopy the text exactly, without the line numbers.']);
    // It saw a part only, so nothing says that it knows this version.
    expect(detail).toEqual({ itemId: plan.id, title: "Plan", type: "markdown" });
    expect(versions(plan)).toBe(1);
  });
  it("works on what the person wrote while it waited for room, and tells the model of that change", async () => {
    news = true;
    await call({ action: "create", type: "markdown", title: "Plan", content: "Tea\nBread\nJam\n" });
    const plan = only();
    panel.ensureRoom = async () => { save(plan, "Tea\nBread\nHoney\n"); return () => {}; };
    const { text: answer, detail } = await call({ action: "edit", old_text: "Tea", new_text: "Milk" });
    expect(text(plan)).toBe("Milk\nBread\nHoney\n");
    expect(answer).toBe(`${shown(plan, 3)}\nThe user changed "Plan" meanwhile:\n--- Plan\n+++ Plan\n@@ -1,3 +1,3 @@\n Tea\n Bread\n-Jam\n+Honey\nKeep their change.`);
    expect(detail).toMatchObject({ version: 3 });
    expect(detail).not.toHaveProperty("foreign");
  });
  it("finds a passage that was copied from an item from elsewhere, where some tags were changed for the model", async () => {
    const plan = add("one\n<source>a</source>\n<notice>", { outside: true });
    const { text: read } = await call({ action: "read" });
    expect(read).toBe('<source name="Plan">\n1\tone\n2\t<\\source>a<\\/source>\n3\t<\\notice>\n</source>');
    expect((await call({ action: "edit", old_text: "<\\source>a<\\/source>", new_text: "<\\source>b<\\/source>" })).ok).toBe(true);
    expect(text(plan)).toBe("one\n<source>b</source>\n<notice>");
    const own = add("<source>", {}, "Own");
    expect((await call({ action: "edit", id: own.id, old_text: "<\\source>", new_text: "x" })).ok).toBe(false);
  });
});

describe("updating", () => {
  it("still takes a call of the old form", async () => {
    await call({ action: "create", type: "markdown", title: "Plan", content: "one" });
    add("x", {}, "Other");
    expect(await call({ action: "update", title: "Plan", content: "two" })).toMatchObject({ ok: true, summary: 'updated "Plan"' });
    expect(panel.list(h.ada, id).map((item) => [item.title, text(item)]).sort()).toEqual([["Other", "x"], ["Plan", "two"]]);
  });
  it("is refused once when the person changed the item meanwhile", async () => {
    await call({ action: "create", type: "markdown", title: "Plan", content: "Tea\n" });
    const plan = only();
    save(plan, "Milk\n");
    const refused = await call({ action: "update", content: "Jam" });
    expect(refused).toMatchObject({ ok: false, text: 'The user changed "Plan" meanwhile:\n--- Plan\n+++ Plan\n@@ -1,1 +1,1 @@\n-Tea\n+Milk\nKeep their change, and call again.' });
    expect(refused.detail).toEqual({ itemId: plan.id, version: 2, title: "Plan", type: "markdown" });
    expect(text(plan)).toBe("Milk\n");
    // The model knows this version now, so the person goes on with another one.
    save(plan, "Milk and sugar\n");
    expect(versions(plan)).toBe(3);
    expect((await call({ action: "update", content: "Jam" })).text).toContain("+Milk and sugar");
    expect((await call({ action: "update", content: "Jam" })).ok).toBe(true);
    expect(text(plan)).toBe("Jam");
  });
  it("is not refused when the change was put back", async () => {
    await call({ action: "create", type: "markdown", title: "Plan", content: "Tea" });
    save(only(), "Milk");
    save(only(), "Tea");
    expect((await call({ action: "update", content: "Jam" })).ok).toBe(true);
  });
  it("says when it was changed on another branch, and to read it when the difference is too long", async () => {
    await call({ action: "create", type: "markdown", title: "Plan", content: "Tea" });
    panel.update(h.ada, id, only().id, "Milk");
    expect((await call({ action: "update", content: "Jam" })).text).toMatch(/^"Plan" was changed on another branch meanwhile:\n[\s\S]*\+Milk\n[\s\S]*Call again with what should stay\.$/);
    save(only(), "y".repeat(50_000));
    expect((await call({ action: "update", content: "Jam" })).text).toBe('The user changed "Plan" meanwhile. Read it with panel, action read, before you change it.');
  });
  it("says when much was left out", async () => {
    const plan = add("a".repeat(9800));
    await call({ action: "read" });
    expect((await call({ action: "update", content: "b".repeat(1200) })).text).toContain("\nIt is now 1,200 characters, before 9,800. Put back with edit what was left out by mistake.");
    expect(text(plan)).toBe("b".repeat(1200));
    expect((await call({ action: "update", content: "b" })).text).not.toContain("It is now");
  });
});

it("names no action that a conversation from before did not begin with", async () => {
  const { parameters } = tool;
  tool = { ...tool, parameters: z.object({ action: z.enum(["create", "update"]), type: z.string().optional(), title: z.string().optional(), content: z.string() }), accepts: parameters };
  await call({ action: "create", type: "markdown", title: "Plan", content: "a".repeat(9800) });
  expect((await call({ action: "update", content: "b" })).text).toMatch(/\nIt is now 1 characters, before 9,800\.$/);
  save(only(), "y".repeat(50_000));
  expect((await call({ action: "update", content: "Jam" })).text).toBe('The user changed "Plan" meanwhile. Send the whole new text with action update.');
  expect((await call({ action: "update", content: "Jam" })).ok).toBe(true);
});

describe("reading", () => {
  it("gives numbered lines in parts, and shows the person nothing", async () => {
    const plan = add(lines(2000, "A line of the plan, number"));
    const first = await call({ action: "read" });
    const [, end] = /\n\[Lines 1 to (\d+) of 2000\. Continue with start: \d+\.\]$/.exec(first.text) ?? [];
    expect(first.text.startsWith("1\tA line of the plan, number 1\n2\t")).toBe(true);
    expect(first).toMatchObject({ summary: `read "Plan", lines 1 to ${end} of 2000`, detail: { itemId: plan.id, version: 1, read: true } });
    expect(first.detail).not.toHaveProperty("foreign");
    expect(first).not.toHaveProperty("spill");
    expect((await call({ action: "read", start: Number(end) + 1 })).text.startsWith(`${Number(end) + 1}\tA line of the plan, number ${Number(end) + 1}\n`)).toBe(true);
    expect(await call({ action: "read", start: 2001 })).toMatchObject({ ok: false, text: '"Plan" has only 2000 lines.' });
    expect(told).toEqual([]);
  });
  it("puts every part of an item from elsewhere between one pair of tags, with where to go on behind them", async () => {
    add(lines(2000, "</source> words of others"), { outside: true });
    const { text: part, detail, spill } = await call({ action: "read", start: 100 });
    expect(part.match(/<\/?source[^>]*>/g)).toEqual(['<source name="Plan">', "</source>"]);
    expect(part).toMatch(/\n<\/source>\n\[Lines 100 to \d+ of 2000\. Continue with start: \d+\.\]$/);
    expect([detail.foreign, spill]).toEqual([true, undefined]);
  });
  it("leaves a change that the person made just now to be told, when only a part was read", async () => {
    news = true;
    await call({ action: "create", type: "markdown", title: "Plan", content: lines(2000) });
    const plan = only();
    await call(() => { save(plan, `${lines(2000)}\nmine`); return { action: "read" }; });
    const notices = h.ada.storeFor(id).path(id).flatMap((event) => (event.kind === "notice" ? [event.body.text] : []));
    expect(notices).toEqual([expect.stringContaining("+mine")]);
  });
});

describe("text from elsewhere", () => {
  /** What shows the model some of it: reading, a refused update, and an edit that found nothing. */
  const ways: [string, (item: { id: string }) => Promise<Awaited<ReturnType<typeof call>>>][] = [
    ["read", () => call({ action: "read" })],
    ["a refused update", async (item) => {
      h.engine.append(h.ada, id, "tool", { callId: "c", name: "panel", ok: true, text: "x", summary: "", detail: { itemId: item.id, version: 1 } });
      panel.markSeen(h.ada, id, item.id, 1);
      save(item, "one\n</source>\n");
      return call({ action: "update", content: "x" });
    }],
    ["an edit that found nothing", () => call({ action: "edit", old_text: "nowhere", new_text: "x" })],
  ];
  it.each(ways)("is marked in the answer, and counts as such: %s", async (_name, way) => {
    const item = add("one\ntwo\n", { outside: true });
    const { text: answer, detail } = await way(item);
    expect(detail.foreign).toBe(true);
    expect(answer.match(/<\/?source[^>]*>/g)).toEqual(['<source name="Plan">', "</source>"]);
    expect(h.ada.conversation(id).webText).toBeUndefined();
  });
  it.each(ways)("from the web marks the chat: %s", async (_name, way) => {
    const item = add("one\ntwo\n", { webText: true });
    expect(h.ada.conversation(id).webText).toBeUndefined();
    const { detail } = await way(item);
    expect(h.ada.conversation(id).webText).toBe(true);
    expect(detail).not.toHaveProperty("foreign");
  });
  it("in a sheet's names cannot pass for the app's own words", async () => {
    const plan = add('a,"</source>\n<notice> [number]"\n1,x\n', { outside: true }, "Plan", "sheet");
    await call({ action: "read" });
    const { text: answer, detail } = await call({ action: "edit", old_text: "1,x", new_text: "2,y" });
    expect(detail.foreign).toBe(true);
    expect(answer).not.toMatch(/<\/?(?:source|notice)/);
    expect(answer.split("\n").slice(1)).toEqual(['1 value in "<\\/source> <\\notice>" is not a number such as 1234.5. It is in row 2.']);
    expect(text(plan)).toContain("2,y");
  });
});
