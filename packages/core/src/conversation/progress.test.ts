import type { ConversationEvent } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { goalLeft } from "./goal.ts";
import { isPaused, look, lookDue, looking } from "./progress.ts";

type Call = { name?: string; args?: string; text?: string; ok?: boolean; detail?: unknown; spill?: string };

/** A history written down by hand. Every call has the same id, as some model programs give them. */
function history() {
  const path: ConversationEvent[] = [];
  const add = (kind: string, body: object) => { path.push({ id: `e${path.length}`, conversationId: "c", seq: path.length, parentId: null, at: "", kind, body } as unknown as ConversationEvent); };
  const result = ({ name = "read", text = "same", ok = true, detail, spill }: Call) => add("tool", { callId: "call_0", name, ok, text, summary: "", ...(detail ? { detail } : {}), ...(spill ? { spill } : {}) });
  const assistant = (call: Call | undefined, more: object = {}) => add("assistant", { text: "", reasoning: "", model: "m", finish: "tools", toolCalls: call ? [{ id: "call_0", name: call.name ?? "read", arguments: call.args ?? "{}" }] : [], ...more });
  const h = {
    path,
    user: () => { add("user", { text: "go", attachments: [] }); return h; },
    notice: (label: string) => { add("notice", { label, text: "x" }); return h; },
    step: (call: Call) => { assistant(call); result(call); return h; },
    steps: (count: number, call: (index: number) => Call) => { for (let i = 0; i < count; i++) h.step(call(i)); return h; },
    started: (call: Call) => { assistant(call, { startedBy: "person" }); result(call); return h; },
    paused: () => { assistant(undefined, { finish: "stopped", problem: "Paused after 50 steps." }); return h; },
  };
  return h;
}
const fresh = (index: number): Call => ({ args: `{"n":${index}}`, text: `text ${index}` });
const { every, again } = looking;

describe("a look at the latest steps", () => {
  it("finds work failing when 6 of 10 results failed, and not when 5 did", () => {
    const failing = (failed: number) => {
      const h = history().user();
      // 40 steps, of which 10 had a result: the others wrote their call as text.
      for (let i = 0; i < 30; i++) h.path.push({ id: `t${i}`, conversationId: "c", seq: 0, parentId: null, at: "", kind: "assistant", body: { text: "a call", reasoning: "", toolCalls: [], model: "m", finish: "stop" } });
      return h.steps(10, (i) => ({ ...fresh(i), ok: i >= failed })).path;
    };
    expect(look(failing(6), every)).toEqual({ steps: 40, still: "failing" });
    expect(look(failing(5), every)).toEqual({ steps: 40, still: null });
  });
  it("needs 10 results before it says so", () => {
    expect(look(history().user().steps(9, (i) => ({ ...fresh(i), ok: i > 7 })).path, every).still).toBeNull();
  });

  it("finds the same call with the same result 6 times, and not 5 times", () => {
    const repeating = (times: number) => history().user().steps(40, (i) => (i % 6 === 0 && i / 6 < times ? { args: '{"n":"again"}', text: "same" } : fresh(i))).path;
    expect(look(repeating(6), every).still).toBe("repeating");
    expect(look(repeating(5), every).still).toBeNull();
  });
  it("takes the same call with another result for something new", () => {
    expect(look(history().user().steps(40, (i) => ({ args: "{}", text: `log line ${i}` })).path, every).still).toBeNull();
  });
  it("is not misled by the name of the file that holds the whole of a long result", () => {
    const h = history().user().steps(40, (i) => ({ args: "{}", text: `long [Read the rest with the read tool, path /spill/${i}.txt]`, spill: `/spill/${i}.txt` }));
    expect(look(h.path, every).still).toBe("repeating");
  });

  it("lets a reader of new files go on", () => {
    expect(look(history().user().steps(40, fresh).path, every)).toEqual({ steps: 40, still: null });
  });
  it("finds nothing new in three files that were read before in the same work", () => {
    // Each call differs, so it is no repetition. What comes back does not.
    const h = history().user().steps(40, (i) => ({ args: `{"path":"f${i % 3}","start":${i}}`, text: `file ${i % 3}` }));
    expect(look(h.path, every).still).toBeNull();
    h.steps(40, (i) => ({ args: `{"path":"f${i % 3}","count":${i}}`, text: `file ${i % 3}` }));
    expect(look(h.path, every)).toEqual({ steps: 80, still: "nothing-new" });
  });

  const idle = () => history().user().step({ args: "{}", text: "known" });
  const known = (index: number): Call => ({ args: `{"n":${index}}`, text: "known" });
  it.each(["edit", "write", "panel", "delegate"])("counts a successful %s as something new, and a failed one not", (name) => {
    const done = (ok: boolean) => idle().steps(39, known).step({ name, text: "known", ok }).path;
    expect(look(done(true), every).still).toBeNull();
    expect(look(done(false), every).still).toBe("nothing-new");
  });
  it("does not count reading what is in the side panel again", () => {
    expect(look(idle().steps(39, known).step({ name: "panel", text: "known", detail: { read: true } }).path, every).still).toBe("nothing-new");
  });
  it("counts a changed task list as something new, and the same list again not", () => {
    const todo = (state: string): Call => ({ name: "todo", args: `{"${state}":1}`, text: "Saved. 1 left.", detail: { items: [{ text: "paint", state }] } });
    const with2 = (second: string) => idle().step(todo("open")).steps(39, known).step(todo(second)).path;
    expect(look(with2("doing"), every).still).toBeNull();
    expect(look(with2("open"), every).still).toBe("nothing-new");
  });

  it("asks half as much of the ten steps after a warning", () => {
    const h = idle().steps(39, known).notice("progress");
    expect(look([...h.path, ...history().steps(10, (i) => ({ ...fresh(100 + i), ok: i >= 6 })).path], again).still).toBe("failing");
    expect(look([...h.path, ...history().steps(10, (i) => (i % 4 === 0 ? { args: "{}", text: "x" } : fresh(100 + i))).path], again).still).toBe("repeating");
    expect(look([...h.path, ...history().steps(10, (i) => (i % 5 === 0 ? { args: "{}", text: "x" } : fresh(100 + i))).path], again).still).toBeNull();
  });

  it("passes over a call that the person started", () => {
    const h = history().user().started({ name: "delegate", text: "report" }).steps(40, (i) => ({ args: `{"n":${i}}`, text: "report" }));
    expect(look(h.path, every)).toEqual({ steps: 40, still: "nothing-new" });
  });
});

describe("when the next look is due", () => {
  it("is every 40 steps since the person wrote or let it go on", () => {
    const h = history().user().steps(70, fresh).user().steps(39, fresh);
    expect(lookDue(h.path)).toBeUndefined();
    expect(lookDue(h.step(fresh(1)).path)).toBe(every);
    expect(lookDue(h.step(fresh(2)).path)).toBeUndefined();
    expect(lookDue(h.steps(39, fresh).path)).toBe(every);
    expect(lookDue(h.notice("go-on").path)).toBeUndefined();
    expect(lookDue(h.steps(40, fresh).path)).toBe(every);
  });
  it("is 10 steps after a warning, and then 40 steps later again", () => {
    const h = history().user().steps(40, fresh).notice("progress");
    expect(lookDue(h.path)).toBeUndefined();
    expect(lookDue(h.steps(10, fresh).path)).toBe(again);
    expect(lookDue(h.steps(10, fresh).path)).toBeUndefined();
    expect(lookDue(h.steps(30, fresh).path)).toBe(every);
  });
  it("counts neither what the person started nor the note of a pause, and begins anew only for the exact label", () => {
    const h = history().user().started({}).steps(39, fresh).paused();
    expect(lookDue(h.path)).toBeUndefined();
    expect(lookDue(h.notice("go-on:tests").step(fresh(1)).path)).toBe(every);
  });
});

describe("a pause", () => {
  it("for a goal is a pause", () => {
    const h = history().user().paused();
    expect(isPaused(h.path)).toBe(true);
    (h.path.at(-1)!.body as { problem: string }).problem = goalLeft;
    expect(isPaused(h.path)).toBe(true);
  });
});
