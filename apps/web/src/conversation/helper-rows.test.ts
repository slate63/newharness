import type { HelperProgress, ToolCall } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { formatSpan } from "../ui/format.ts";
import { applyActivity, applyEvent, applyWork, type OpenConversation } from "../state/open-conversation.ts";
import { besides, filesLine, lineOf, namesOf, type Row, rowsOf, stepLine, summaryOf, titleOf } from "./helper-rows.ts";
import type { EventOf } from "./history.ts";

const call = (args: object): ToolCall => ({ id: "c1", name: "delegate", arguments: JSON.stringify(args) });
const three = call({ tasks: [{ id: "a", helper: "scout", task: "Look around." }, { id: "b", helper: "builder", task: "Build it.", needs: ["a"], files: ["x.ts"] }, { id: "c", helper: "reviewer", task: "Judge it.", needs: ["a", "b"] }] });
const progress = (...tasks: Partial<HelperProgress["tasks"][number]>[]): HelperProgress => ({ callId: "c1", ms: 5000, tasks: tasks.map((task, index) => ({ id: "abc"[index] as string, helper: "scout", state: "waiting", startedMs: null, ms: 0, ...task })) });
const result = (detail: unknown, over: Partial<EventOf<"tool">["body"]> = {}): EventOf<"tool"> => ({ id: "e", conversationId: "x", seq: 1, parentId: null, at: "", kind: "tool", body: { callId: "c1", name: "delegate", ok: true, text: "the text", summary: "", detail, ...over } });
const states = (rows: Row[]) => rows.map((row) => row.state).join();

describe("the map of tasks", () => {
  it("shows how far each is while they work, with the time going on", () => {
    const rows = rowsOf(three, null, progress({ state: "done", startedMs: 0, ms: 2000, said: "Found it" }, { state: "running", startedMs: 2000, ms: 3000, now: { what: "tool", tool: "read", about: "x.ts" } }, {}), true, 1500);
    expect(rows.map((row) => [row.name, row.state, row.ms, lineOf(row, rows)])).toEqual([["a", "done", 2000, "Found it"], ["b", "running", 4500, "Reading x.ts"], ["c", "waiting", 0, "Waits for b"]]);
    expect(summaryOf(rows)).toBe("1 of 3 done, 1 at work");
  });
  it("takes everything from the result once there is one", () => {
    const step = { n: 1, tool: "read", about: "x", state: "done", summary: "read x" };
    const rows = rowsOf(three, result({ reports: [{ id: "a", state: "done", text: "A", turns: 1, startedMs: 0, ms: 10, said: "A", steps: [step], earlier: 2 }, { id: "b", state: "stopped", text: "B", turns: 0 }, { id: "c", state: "skipped", text: "C", turns: 0 }] }), progress({ state: "running" }, {}, {}), false);
    expect(states(rows)).toBe("done,stopped,skipped");
    expect(rows[0]).toMatchObject({ ms: 10, steps: [step], earlier: 2, report: { text: "A" } });
    // Kept before there were times.
    expect(rows[1]).toMatchObject({ ms: null, startedMs: null, steps: [] });
    expect(summaryOf(rows)).toBe("1 of 3 done, 2 not done");
  });
  it("never looks as if it still ran after the server was cut off", () => {
    expect(states(rowsOf(three, result(undefined, { ok: false, summary: "did not run" }), null, false))).toBe("interrupted,interrupted,interrupted");
    expect(states(rowsOf(three, null, null, false))).toBe("interrupted,interrupted,interrupted");
  });
  it("is not there for a list that was refused, or before anything is known", () => {
    expect(rowsOf(three, result(undefined, { ok: false, summary: "the list of tasks was refused" }), null, false)).toEqual([]);
    expect(rowsOf(three, null, null, true)).toEqual([]);
  });
  it("shows the short form as a list of one, named by what it was asked", () => {
    const lone = call({ task: "Count the pages. Then stop." });
    expect(rowsOf(lone, null, { ...progress(), tasks: [{ id: "task", helper: "builder", state: "running", startedMs: 0, ms: 1 }] }, true)).toMatchObject([{ id: "task", name: "Count the pages.", state: "running" }]);
    expect(rowsOf(lone, result({ task: "x", turns: 2, state: "done", startedMs: 0, ms: 5, said: "Four", steps: [], earlier: 0 }), null, false)).toMatchObject([{ state: "done", report: { text: "the text", turns: 2 }, said: "Four" }]);
    // From before: shown as it was.
    expect(rowsOf(lone, result({ task: "x", turns: 2 }), null, false)).toEqual([]);
  });
});

describe("words about a task", () => {
  const row = (id: string, startedMs: number | null, ms: number | null, over: Partial<Row> = {}): Row => ({ id, name: id, title: id, helper: "scout", task: id, needs: [], files: [], check: "", state: "done", startedMs, ms, now: null, said: "", report: null, steps: [], earlier: 0, ...over });
  it("finds the ones that were at work together", () => {
    const rows = [row("a", 0, 100), row("b", 100, 50), row("c", 120, 500), row("d", null, null)];
    expect(rows.map((each) => besides(each, rows).map((other) => other.id).join())).toEqual(["", "c", "b", ""]);
  });
  it("makes a short title of a long task", () => {
    expect(titleOf("## Read `src/app.ts` first. Then more.\nAnd more")).toBe("Read src/app.ts first.");
    expect(titleOf("No end\nsecond")).toBe("No end");
    expect(titleOf("word ".repeat(100))).toHaveLength(100);
  });
  it("says what a helper does", () => {
    const at = (now: Row["now"], state = "running") => lineOf(row("a", 0, 1, { state, now }), []);
    expect([at({ what: "queued", tool: "", about: "" }), at({ what: "writing", tool: "", about: "" }), at({ what: "preparing", tool: "write", about: "" }), at({ what: "tool", tool: "odd", about: "" }), at(null)]).toEqual(["Waiting for the model to be free", "Writing", "Next: Write file", "odd", "Thinking"]);
    expect(at({ what: "tool", tool: "write", about: "x" }, "asking")).toBe("Its request is above the message box");
    expect(lineOf(row("a", null, null, { state: "waiting" }), [])).toBe("Waits for its turn");
  });
  it("names files, others and steps", () => {
    expect([filesLine({ helper: "builder", files: ["a", "b"] }), filesLine({ helper: "joiner", files: [] }), filesLine({ helper: "scout", files: [] })]).toEqual(["May change a, b", "May change any file in the workspace", "Changes no files"]);
    expect([namesOf(["a"]), namesOf(["a", "b"]), namesOf(["a", "b", "c", "d", "e"])]).toEqual(["a", "a and b", "a, b, c, and 2 others"]);
    expect(stepLine({ about: "a.ts", summary: "read a.ts, lines 1 to 2 of 2" })).toBe("a.ts, lines 1 to 2 of 2");
    expect(stepLine({ about: "a.ts", summary: "no change" })).toBe("a.ts, no change");
    expect(stepLine({ about: "a.ts", summary: "" })).toBe("a.ts");
  });
  it("tells times in two parts at most", () => {
    expect([200, 12_900, 60_000, 125_000, 3_780_000].map(formatSpan)).toEqual(["under 1 s", "12 s", "1 min", "2 min 5 s", "1 h 3 min"]);
  });
});

describe("live news of helpers", () => {
  const open: OpenConversation = { id: "x", status: "ready", problem: null, events: [], head: null, pending: [], context: null, suggested: [], todo: [], background: [], jobId: null, partial: null, helpers: progress({ state: "running" }, { state: "running" }) };
  it("changes only the helpers it names, and only of the same call", () => {
    const now = { what: "writing", tool: "", about: "" } as const;
    const next = applyActivity(open, { type: "conversation.helper-activity", id: "x", callId: "c1", tasks: [{ id: "b", now }] });
    expect(next.helpers?.tasks.map((task) => task.now)).toEqual([undefined, now]);
    expect(applyActivity(open, { type: "conversation.helper-activity", id: "x", callId: "old", tasks: [{ id: "b", now }] })).toBe(open);
  });
  it("keeps the map until the result takes its place", () => {
    const after = applyWork(open, { type: "conversation.work", id: "x", todo: [], background: [] });
    expect(after.helpers).toBe(open.helpers);
    expect(applyEvent(after, result({}), "e").helpers).toBeUndefined();
  });
});
