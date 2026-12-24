import type { ConversationEvent } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { checkNotice, clearNotice, goalNotice, goalOn, swarmAgain, swarmNotice, swarmOwed } from "./goal.ts";
import { goOnNotice } from "./progress.ts";

/** A history written down by hand, as in the tests of progress.ts. */
function history() {
  const path: ConversationEvent[] = [];
  const add = (kind: string, body: object) => { path.push({ id: `e${path.length}`, conversationId: "c", seq: path.length, parentId: null, at: "", kind, body } as unknown as ConversationEvent); };
  const h = {
    path,
    user: () => { add("user", { text: "go", attachments: [] }); return h; },
    notice: (body: object) => { add("notice", body); return h; },
    reply: (text: string, calls: string[] = [], more: object = {}) => { add("assistant", { text, reasoning: "", model: "m", finish: calls.length ? "tools" : "stop", toolCalls: calls.map((name) => ({ id: "call_0", name, arguments: "{}" })), ...more }); return h; },
    result: (name: string, ok = true, more: object = {}) => { add("tool", { callId: "call_0", name, ok, text: "done", summary: "", ...more }); return h; },
  };
  return h;
}
const goal = "the tests pass";
const set = () => history().user().notice(goalNotice(goal));
const asked = () => set().reply("I am done.").notice(checkNotice(goal));

describe("a goal read from the events", () => {
  it("stands from its notice until it is cleared", () => {
    expect(goalOn(history().user().reply("Hello.").path)).toBeUndefined();
    const h = set().reply("Working.");
    expect(goalOn(h.path)).toEqual({ text: goal, checks: 0 });
    expect(goalOn(h.notice(clearNotice).path)).toBeUndefined();
    expect(goalOn(h.notice(checkNotice(goal)).reply("Goal not reached.").path)).toBeUndefined();
  });

  it.each(["Goal reached: the tests pass.", "**Goal reached**", "goal reached.", "> \"Goal reached\"", "__Goal reached__", "_Goal reached_"])("ends with a reply to a check that begins %j", (text) => {
    expect(goalOn(asked().reply(text).path)).toBeUndefined();
  });

  it.each(["Goal not reached: two tests fail.", "Not yet. Goal reached comes later.", "Goal reachedness is unknown.", "Goal reached2", ""])("stays when the reply to a check is %j", (text) => {
    expect(goalOn(asked().reply(text).path)).toEqual({ text: goal, checks: 1 });
  });

  it("stays when Goal reached comes with a tool call, or in a later step", () => {
    const h = asked().reply("Goal reached", ["bash"]);
    expect(goalOn(h.path)).toEqual({ text: goal, checks: 1 });
    expect(goalOn(h.result("bash", false).reply("Goal reached").path)).toEqual({ text: goal, checks: 1 });
  });

  it("stays when Goal reached has no check before it", () => {
    expect(goalOn(set().reply("Goal reached").path)).toEqual({ text: goal, checks: 0 });
    expect(goalOn(asked().user().reply("Goal reached").path)).toEqual({ text: goal, checks: 0 });
  });

  it("is not judged by the note that a reply was stopped, nor by a call the person started", () => {
    const h = asked().reply("Goal reached", [], { finish: "stopped" }).reply("Goal reached", [], { startedBy: "person" });
    expect(goalOn(h.path)).toEqual({ text: goal, checks: 1 });
    expect(goalOn(h.reply("Goal reached").path)).toBeUndefined();
  });

  it("counts checks, and begins anew after a tool result that worked, or Go on", () => {
    const check = (h: ReturnType<typeof history>) => h.notice(checkNotice(goal)).reply("Goal not reached.");
    const h = set().reply("I am done.");
    expect(goalOn(h.path)?.checks).toBe(0);
    expect(goalOn(check(h).path)?.checks).toBe(1);
    expect(goalOn(check(h).path)?.checks).toBe(2);
    expect(goalOn(h.reply("", ["bash"]).result("bash").path)?.checks).toBe(0);
    expect(goalOn(check(h).path)?.checks).toBe(1);
    expect(goalOn(h.notice(goOnNotice).path)?.checks).toBe(0);
  });

  it("a message from the person begins the count anew", () => {
    const h = asked().reply("Goal not reached.").notice(checkNotice(goal)).reply("Goal not reached.");
    expect(goalOn(h.path)?.checks).toBe(2);
    expect(goalOn(h.user().path)).toEqual({ text: goal, checks: 0 });
    expect(goalOn(h.reply("I tried.").notice(checkNotice(goal)).path)?.checks).toBe(1);
  });

  it("does not begin anew after a failed tool result", () => {
    expect(goalOn(asked().reply("", ["bash"]).result("bash", false).path)?.checks).toBe(1);
  });

  it("is replaced by a new one, which counts from nothing", () => {
    const h = asked().reply("Goal not reached.").notice(goalNotice("the docs are written"));
    expect(goalOn(h.path)).toEqual({ text: "the docs are written", checks: 0 });
    // The check was for the old goal.
    expect(goalOn(h.reply("Goal reached").path)).toEqual({ text: "the docs are written", checks: 0 });
  });
});

describe("a swarm is owed", () => {
  const wanted = () => history().user().notice(swarmNotice);
  /** What delegate notes when helpers ran. */
  const ran = { detail: { reports: [{ id: "a", state: "done" }] } };
  it("from its notice until helpers ran", () => {
    expect(swarmOwed(history().user().path)).toBe(false);
    expect(swarmOwed(wanted().path)).toBe(true);
    expect(swarmOwed(wanted().reply("I will do it myself.").path)).toBe(true);
    expect(swarmOwed(wanted().reply("", ["delegate"]).result("delegate", true, ran).path)).toBe(false);
  });
  it.each([
    ["a list", { reports: [{ id: "a", state: "done" }, { id: "b", state: "failed" }] }],
    ["one task", { task: "look around", turns: 3, state: "failed" }],
  ])("helpers that ran count, also when one failed: %s", (_form, detail) => {
    expect(swarmOwed(wanted().reply("", ["delegate"]).result("delegate", false, { detail }).path)).toBe(false);
  });
  it("still after a delegate that was refused, or another tool that worked", () => {
    expect(swarmOwed(wanted().reply("", ["delegate"]).result("delegate", false).path)).toBe(true);
    expect(swarmOwed(wanted().reply("", ["delegate"]).result("delegate", false, { detail: { invalid: true } }).path)).toBe(true);
    expect(swarmOwed(wanted().reply("", ["bash"]).result("bash").path)).toBe(true);
  });
  it("only once: not after the model was sent back", () => {
    expect(swarmOwed(wanted().reply("Done.").notice(swarmAgain).path)).toBe(false);
  });
  it("not for an older message", () => {
    expect(swarmOwed(wanted().reply("Done.").user().path)).toBe(false);
  });
  it("again for a newer one, though an older one was handed on", () => {
    const h = wanted().reply("", ["delegate"]).result("delegate", true, ran).reply("Done.").user().notice(swarmNotice);
    expect(swarmOwed(h.path)).toBe(true);
  });
});
