import type { ConversationEvent, PushedEvent } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bus } from "../users/bus.ts";
import { HelperBoard, HelperBoards, limits, saidIn } from "./board.ts";
import type { HelperTask } from "./plan.ts";

const task = (id: string): HelperTask => ({ id, helper: "scout", task: id, needs: [], files: null, check: "" });
const base = { id: "e", conversationId: "child", seq: 1, parentId: null, at: "" };
const said = (text: string, ...calls: [string, string, object][]): ConversationEvent => ({ ...base, kind: "assistant", body: { text, reasoning: "", model: "m", finish: calls.length ? "tools" : "stop", toolCalls: calls.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) })) } });
const result = (callId: string, summary: string, ok = true): ConversationEvent => ({ ...base, kind: "tool", body: { callId, name: "read", ok, text: "x".repeat(50_000), summary } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function shown(count = 1) {
  let time = 1000;
  const bus = new Bus();
  const boards = new HelperBoards(bus);
  const browser = (userId: string, ...open: string[]) => { const got: PushedEvent[] = []; const set = new Set(open); bus.add({ userId, sessionId: "s", open: set, send: (event) => got.push(event) }); return { got, set }; };
  const board = new HelperBoard("c1", Array.from({ length: count }, (_x, index) => task(`t${index}`)), () => time);
  const takeAway = boards.show("ada", "conv", board);
  const pass = (ms: number) => { time += ms; vi.advanceTimersByTime(ms); };
  return { bus, boards, board, browser, takeAway, pass };
}

describe("what is known of helpers at work", () => {
  it("says when each started and how long it ran", () => {
    const { board, pass } = shown(2);
    pass(100);
    board.set("t0", "running");
    pass(400);
    expect(board.progress()).toEqual({ callId: "c1", ms: 500, tasks: [{ id: "t0", helper: "scout", state: "running", startedMs: 100, ms: 400 }, { id: "t1", helper: "scout", state: "waiting", startedMs: null, ms: 0 }] });
    board.set("t0", "asking");
    board.set("t0", "running");
    pass(100);
    board.set("t0", "done", { state: "done", text: "# Found it\n\nMore", turns: 1 });
    pass(5000);
    expect(board.progress().tasks[0]).toEqual({ id: "t0", helper: "scout", state: "done", startedMs: 100, ms: 500, said: "Found it" });
  });
  it("follows the calls of a reply one after another", () => {
    const { board } = shown();
    const watch = board.watch("t0");
    const doing = () => board.progress().tasks[0]?.now;
    watch.activity("queued");
    expect(doing()).toEqual({ what: "queued", tool: "", about: "" });
    watch.activity("running");
    expect(doing()?.what).toBe("thinking");
    watch.delta("text", "Let me ");
    watch.delta("text", "look.");
    expect(doing()?.what).toBe("writing");
    expect(board.work("t0").text).toBe("Let me look.");
    watch.delta("tool", "read");
    expect(doing()).toEqual({ what: "preparing", tool: "read", about: "" });
    watch.event(said("Let me look.", ["1", "read", { path: "src/app.ts" }], ["2", "run", { command: "ls\npwd", reason: "x" }]));
    expect(doing()).toEqual({ what: "tool", tool: "read", about: "src/app.ts" });
    watch.event(result("1", "read src/app.ts, lines 1 to 9 of 9"));
    expect(doing()).toEqual({ what: "tool", tool: "run", about: "ls" });
    watch.event(result("2", "ran ls (exit 1)", false));
    expect(doing()?.what).toBe("thinking");
    expect(board.work("t0").steps).toEqual([
      { n: 1, tool: "read", about: "src/app.ts", state: "done", summary: "read src/app.ts, lines 1 to 9 of 9" }, { n: 2, tool: "run", about: "ls", state: "failed", summary: "ran ls (exit 1)" },
    ]);
    // The next reply starts a new text; until then the last one stays.
    expect(board.work("t0").text).toBe("Let me look.");
    watch.delta("text", "Done");
    expect(board.work("t0").text).toBe("Done");
  });
  it("leaves no step running once the helper has ended, and nothing changes afterwards", () => {
    const { board } = shown();
    const watch = board.watch("t0");
    board.set("t0", "running");
    watch.event(said("", ["1", "read", { path: "a" }]));
    board.set("t0", "stopped", { state: "stopped", text: "Stopped.", turns: 1 });
    watch.delta("text", "late");
    expect(board.work("t0").steps[0]?.state).toBe("failed");
    expect(board.progress().tasks[0]).not.toHaveProperty("now");
  });
  it("takes one plain line from a report", () => {
    expect(saidIn("\n- **Two** places in [the site](http://x)\n- more")).toBe("Two places in the site");
    expect(saidIn("I tried.\n[It stopped early: the model broke]", true)).toBe("It stopped early: the model broke");
    expect(saidIn("word ".repeat(200)).length).toBe(limits.said);
    expect(saidIn("---\n\n")).toBe("");
  });
});

describe("what is sent", () => {
  const size = (value: unknown) => JSON.stringify(value).length;
  it("tells everybody who has the conversation open what helpers do, but not at the pace of the model", () => {
    const { board, browser, pass } = shown(12);
    const ada = browser("ada", "conv");
    const others = [browser("ada"), browser("eve", "conv")];
    const watches = Array.from({ length: 12 }, (_x, index) => board.watch(`t${index}`));
    for (let tick = 0; tick < 1000; tick++) {
      for (const [index, watch] of watches.entries()) { watch.event(said("", [`${tick}`, "run", { command: `${index} ${tick} ${"x".repeat(5000)}` }])); watch.event(result(`${tick}`, "y".repeat(5000))); watch.delta("text", "words ".repeat(20)); }
      pass(10);
    }
    // Ten seconds.
    const { got } = ada;
    expect(got.length).toBeGreaterThan(10);
    expect(got.length).toBeLessThanOrEqual(10_000 / limits.activityEvery + 1);
    expect(new Set(got.map((event) => event.type))).toEqual(new Set(["conversation.helper-activity"]));
    expect(Math.max(...got.map(size))).toBeLessThan(4000);
    expect(others.flatMap((each) => each.got)).toEqual([]);
  });
  it("sends the work of a helper only to a browser that has it open, cut and at a limited pace", () => {
    const { board, boards, browser, pass } = shown(2);
    const [looks, only] = [browser("ada", "conv"), browser("ada", "conv")];
    const first = boards.open("ada", { id: "conv", callId: "c1", taskId: "t0" }, looks.set);
    expect(first).toEqual({ callId: "c1", taskId: "t0", steps: [], earlier: 0, text: "", textCut: false, report: null });
    const [watch, other] = [board.watch("t0"), board.watch("t1")];
    for (let tick = 0; tick < 1000; tick++) {
      watch.event(said("", [`${tick}`, "run", { command: "x".repeat(5000) }]));
      watch.event(result(`${tick}`, "y".repeat(5000)));
      watch.delta("text", "long words ".repeat(50));
      other.delta("text", "not looked at");
      pass(10);
    }
    const works = looks.got.flatMap((event) => (event.type === "conversation.helper-work" ? [event.work] : []));
    expect(works.length).toBeGreaterThan(10);
    expect(works.length).toBeLessThanOrEqual(10_000 / limits.workEvery + 1);
    expect(new Set(works.map((work) => work.taskId))).toEqual(new Set(["t0"]));
    expect(Math.max(...works.map(size))).toBeLessThan(25_000);
    expect(works.at(-1)).toMatchObject({ textCut: false });
    expect(works.at(-1)?.steps).toHaveLength(limits.steps);
    expect((works.at(-1)?.steps?.length ?? 0) + (works.at(-1)?.earlier ?? 0)).toBeGreaterThan(900);
    expect(only.got.some((event) => event.type === "conversation.helper-work")).toBe(false);

    // While only text arrives, the steps are not sent again.
    pass(1000);
    const before = looks.got.length;
    watch.delta("text", "z".repeat(limits.text * 3));
    const next = looks.got.slice(before).find((event) => event.type === "conversation.helper-work");
    expect(next?.type === "conversation.helper-work" && next.work).toMatchObject({ textCut: true });
    expect(next?.type === "conversation.helper-work" && next.work.steps).toBe(undefined);
    expect(next?.type === "conversation.helper-work" && next.work.text.length).toBe(limits.text);

    boards.close({ id: "conv", callId: "c1", taskId: "t0" }, looks.set);
    const after = looks.got.length;
    watch.delta("text", "more");
    pass(1000);
    expect(looks.got.slice(after).filter((event) => event.type === "conversation.helper-work")).toEqual([]);
  });
  it("sends the report at once, and nothing after the call", () => {
    const { board, boards, browser, takeAway, pass } = shown();
    const ada = browser("ada", "conv");
    const helper = { id: "conv", callId: "c1", taskId: "t0" };
    boards.open("ada", helper, ada.set);
    const watch = board.watch("t0");
    watch.delta("text", "a");
    watch.delta("text", "b");
    board.set("t0", "done", { state: "done", text: "r".repeat(limits.report + 1), turns: 1 });
    const last = ada.got.at(-1);
    expect(last?.type === "conversation.helper-work" && last.work.report).toEqual({ text: "r".repeat(limits.report), cut: true });
    takeAway();
    const count = ada.got.length;
    pass(5000);
    expect(ada.got).toHaveLength(count);
    expect([...ada.set]).toEqual(["conv"]);
    expect(boards.progress("conv")).toBeUndefined();
    expect(() => boards.open("ada", helper, ada.set)).toThrow(/no longer exists/);
  });
  it("shows and stops nothing for another person, another call or an unknown task", async () => {
    const { boards, board } = shown();
    let stopped = 0;
    board.stop = async () => { stopped++; };
    const helper = { id: "conv", callId: "c1", taskId: "t0" };
    const opened = new Set<string>();
    for (const [userId, over] of [["eve", {}], ["ada", { id: "x" }], ["ada", { callId: "x" }], ["ada", { taskId: "x" }]] as const) {
      expect(() => boards.open(userId, { ...helper, ...over }, opened)).toThrow(/no longer exists/);
      await expect(boards.stop(userId, { ...helper, ...over })).rejects.toThrow(/no longer exists/);
    }
    expect(opened.size + stopped).toBe(0);
    await boards.stop("ada", helper);
    expect(stopped).toBe(1);
  });
});
