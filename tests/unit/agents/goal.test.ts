import { describe, expect, it } from "vitest";
import { z } from "zod";
import { forkConversation } from "../../../packages/core/src/conversation/fork.ts";
import { goalLeft, goalNotice, goalOn } from "../../../packages/core/src/conversation/goal.ts";
import { atLimit } from "../../../packages/core/src/conversation/progress.ts";
import { todoTool } from "../../../packages/core/src/tools/todo.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
const goal = "all three files exist";
const write = defineTool({ name: "write", description: "Writes.", kinds: ["agent"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Written.", summary: "written" }) });
/** Answers the same whatever is asked, so a model that only looks learns nothing. */
const search = defineTool({ name: "search", description: "Searches.", kinds: ["agent"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Nothing found.", summary: "nothing" }) });
const tools = () => [todoTool, write, search];
const says = (text: string): FakeReply => ({ text });
const writes = (n: number, text = ""): FakeReply => ({ text, calls: [{ name: "write", args: { n } }] });
/** A list of one task. */
const list = (state: "open" | "done"): FakeReply => ({ calls: [{ name: "todo", args: { items: [{ text: "part 1", state }] } }] });
const slow: FakeReply = { text: "word ".repeat(200), delayMs: 20 };
/** Replies in order. One that is a function does something first, while the request is under way. */
const script = (...replies: (FakeReply | (() => FakeReply))[]) => (_request: unknown, index: number): FakeReply => {
  const reply = replies[index] ?? says("Nothing more to say.");
  return typeof reply === "function" ? reply() : reply;
};
const path = (h: Harness, id: string) => h.ada.conversations.path(id);
/** What the app said about the goal and the list, in order. */
const told = (h: Harness, id: string) => path(h, id).flatMap((event) => (event.kind === "notice" && /^(goal|go-on)/.test(event.body.label) ? [event.body.label] : []));
const goalNow = (h: Harness, id: string) => h.engine.withActivity(h.ada, h.ada.conversation(id)).goal;
const lastSent = (h: Harness, index: number) => h.model.requests[index]?.messages.at(-1)?.content;
const rests = (h: Harness, id: string) => expect.poll(() => h.engine.isRunning(id), { timeout: 10_000 }).toBe(false);
/** Work whose first message came with the goal, until it comes to rest. */
const withGoal = async (replies: FakeReply[], change: object = {}, turnLimit = 200) => {
  const h = await createHarness(script(...replies), { tools, turnLimit: () => turnLimit });
  const { id } = h.create({ kind: "agent" });
  if (Object.keys(change).length) h.ada.conversations.update(id, change);
  await (await h.engine.send(h.ada, id, { text: "make three files", attachments: [] }, { notices: [goalNotice(goal)] })).finished;
  return { h, id };
};
/** Work without a goal. `replies` gets what sets one meanwhile, and what tells the goal that a page is shown. */
const without = async (replies: (set: (to: string | null) => void, shown: () => ReturnType<typeof goalNow>) => (FakeReply | (() => FakeReply))[]) => {
  const h = await createHarness(undefined, { tools });
  const { id } = h.create({ kind: "agent" });
  h.model.script = script(...replies((to) => h.engine.setGoal(h.ada, id, to), () => goalNow(h, id)));
  return { h, id };
};

describe("a goal", () => {
  it("asks whether the goal holds when the work would end, and ends when the model says so", async () => {
    const { h, id } = await withGoal([says("Done."), says("Goal reached: all three exist.")]);
    expect(h.model.requests).toHaveLength(2);
    expect(lastSent(h, 1)).toContain("The user's goal is: all three files exist");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached: all three exist." });
    expect(goalNow(h, id)).toBeNull();
  });

  it("sends the model on when it is not reached", async () => {
    const { h, id } = await withGoal([says("Done."), writes(3, "Goal not reached, one is missing."), says("Now done."), says("Goal reached.")]);
    expect(h.model.requests).toHaveLength(4);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
    expect(goalNow(h, id)).toBeNull();
  });

  it("pauses after two checks without a tool result that worked", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached.")]);
    expect(h.model.requests).toHaveLength(3);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: goalLeft });
    expect(goalNow(h, id)).toBe(goal);
  });

  it("Go on begins the count anew", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal not reached."), says("Goal not reached.")]);
    h.engine.goOn(h.ada, id);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(6);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "go-on", "goal:check", "goal:check"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: goalLeft });
    expect(goalNow(h, id)).toBe(goal);
  });

  it("is asked about again after a message from the person, though the work was paused for it", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("I looked again."), says("Goal reached.")]);
    expect(h.reply(id)?.body).toMatchObject({ problem: goalLeft });
    await h.say(id, "look in the other folder");
    expect(h.model.requests).toHaveLength(5);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:check"]);
    expect(lastSent(h, 4)).toContain("The user's goal is: all three files exist");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
  });

  it("finishes the list first", async () => {
    const { h, id } = await withGoal([list("open"), says("Done."), list("done"), says("Now done."), says("Goal reached.")]);
    expect(h.model.requests).toHaveLength(5);
    expect(told(h, id)).toEqual(["goal", "go-on:list", "goal:check"]);
    expect(goalNow(h, id)).toBeNull();
  });

  it("is not checked in plan mode", async () => {
    const { h, id } = await withGoal([says("This is the plan.")], { mode: "plan" });
    expect(h.model.requests).toHaveLength(1);
    expect(told(h, id)).toEqual(["goal"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "This is the plan." });
    expect(goalNow(h, id)).toBe(goal);
  });

  it("the limit on steps still pauses the work", async () => {
    const { h, id } = await withGoal([writes(1), writes(2), writes(3), writes(4)], {}, 3);
    expect(h.model.requests).toHaveLength(3);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: 'Paused after 3 steps. Send a message to let it continue, or choose "Go on".' });
    expect(goalNow(h, id)).toBe(goal);
  });

  it("the limit on steps also ends work that goes on after every check", async () => {
    const { h, id } = await withGoal([says("Done."), writes(1, "Goal not reached."), says("Done."), writes(2, "Goal not reached."), says("Done.")], {}, 5);
    expect(h.model.requests).toHaveLength(5);
    // Each file that was written begins the count of checks anew, so only the limit is left to end this.
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:check"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: atLimit(5) });
    expect(goalNow(h, id)).toBe(goal);
  });

  it("is checked also when commands are written as plain text", async () => {
    const run = defineTool({ name: "run", description: "", kinds: ["agent"], parameters: z.object({}), run: async () => ({ text: "", summary: "" }) });
    const h = await createHarness(script(says("Done."), says("Goal reached.")), { tools: () => [run] });
    h.connections.updateModel("ada", h.ref, { tools: false });
    const { id } = h.create({ kind: "agent" });
    await (await h.engine.send(h.ada, id, { text: "make three files", attachments: [] }, { notices: [goalNotice(goal)] })).finished;
    expect(path(h, id).find((event) => event.kind === "prefix")?.body).toMatchObject({ protocol: "shell" });
    expect(told(h, id)).toEqual(["goal", "goal:check"]);
    expect(h.model.requests).toHaveLength(2);
    expect(goalNow(h, id)).toBeNull();
  });

  it("a fork has the goal and its own count", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal reached.")]);
    const fork = await forkConversation(h.ada, id, async () => () => {});
    expect(goalNow(h, fork.id)).toBe(goal);
    h.engine.goOn(h.ada, fork.id);
    await rests(h, fork.id);
    expect(h.reply(fork.id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
    expect(goalNow(h, fork.id)).toBeNull();
    expect(goalOn(path(h, id))).toEqual({ text: goal, checks: 2 });
  });
});

describe("setting a goal", () => {
  it("clear during the work ends it at the next reply", async () => {
    const seen: unknown[] = [];
    const { h, id } = await without((set, shown) => [() => { set(goal); return writes(1); }, () => { seen.push(shown()); set(null); seen.push(shown()); return says("Two are there."); }]);
    await h.say(id, "make three files");
    // It is gone at once, not only when the reply under way has ended.
    expect(seen).toEqual([goal, null]);
    expect(h.model.requests).toHaveLength(2);
    expect(told(h, id)).toEqual(["goal", "goal:clear"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Two are there." });
    expect(goalNow(h, id)).toBeNull();
  });

  it("clear while the model is asked lets the reply to that check end the work", async () => {
    const { h, id } = await without((set) => [() => { set(goal); return says("Done."); }, () => { set(null); return says("Goal not reached."); }]);
    await h.say(id, "make three files");
    expect(h.model.requests).toHaveLength(2);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:clear"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal not reached." });
  });

  it("can be taken back before the model was told of it", async () => {
    const { h, id } = await without((set) => [() => { set(goal); set(null); return says("Done."); }]);
    await h.say(id, "make three files");
    expect(h.model.requests).toHaveLength(1);
    expect(goalNow(h, id)).toBeNull();
  });

  it("a goal set during the work is checked when it ends", async () => {
    const seen: unknown[] = [];
    const { h, id } = await without((set, shown) => [() => { set(goal); seen.push(shown()); return writes(1); }, says("Done."), says("Goal reached.")]);
    await h.say(id, "make three files");
    // It is shown at once, before the model was told of it.
    expect(seen).toEqual([goal]);
    expect(h.model.requests).toHaveLength(3);
    // After the result of the round under way, not between it and its call.
    expect(path(h, id).filter((event) => event.kind !== "prefix").map((event) => (event.kind === "notice" ? event.body.label : event.kind))).toEqual(["user", "assistant", "tool", "goal", "assistant", "goal:check", "assistant"]);
    expect(h.pushed.some((event) => event.type === "conversation.changed" && event.conversation.goal === goal)).toBe(true);
    expect(goalNow(h, id)).toBeNull();
  });

  it("a goal set during the last reply is checked", async () => {
    const { h, id } = await without((set) => [() => { set(goal); return says("Done."); }, says("Goal reached.")]);
    await h.say(id, "make three files");
    expect(h.model.requests).toHaveLength(2);
    expect(lastSent(h, 1)).toContain("The user's goal is: all three files exist");
    expect(goalNow(h, id)).toBeNull();
  });

  it("starts the work when none is under way", async () => {
    const { h, id } = await without(() => [says("Hello."), says("Goal reached.")]);
    await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    expect(goalNow(h, id)).toBe(goal);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(2);
    expect(lastSent(h, 1)).toContain("The user set a goal for this work: all three files exist");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
    expect(goalNow(h, id)).toBeNull();
  });

  it("starts work again that was stopped", async () => {
    const { h, id } = await without(() => [slow, says("Done."), says("Goal reached.")]);
    const { finished } = await h.engine.send(h.ada, id, { text: "make three files", attachments: [] });
    await expect.poll(() => h.model.requests.length).toBe(1);
    await h.engine.stop(id);
    await finished;
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(3);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
  });

  it("starts work again that was paused because it stood still", async () => {
    const h = await createHarness((_request, index) => (index < 50 ? { calls: [{ name: "search", args: { n: index % 2 } }] } : says(index === 50 ? "Found it." : "Goal reached.")), { tools });
    const { id } = h.create({ kind: "agent" });
    await h.say(id, "find it");
    expect(h.model.requests).toHaveLength(50);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: expect.stringContaining("Paused after 50 steps") });
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(52);
    expect(lastSent(h, 50)).toContain("The user set a goal for this work: all three files exist");
    expect(told(h, id)).toEqual(["go-on", "goal", "goal:check"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Goal reached." });
  });

  it("is not lost when the work is stopped before it was read", async () => {
    const { h, id } = await without((set) => [() => { set(goal); return slow; }]);
    const { finished } = await h.engine.send(h.ada, id, { text: "make three files", attachments: [] });
    await expect.poll(() => h.model.requests.length).toBe(1);
    await h.engine.stop(id);
    await finished;
    expect(h.model.requests).toHaveLength(1);
    expect(told(h, id)).toEqual(["goal"]);
    expect(goalNow(h, id)).toBe(goal);
  });

  it("counts anew when the same goal is set again, and clearing it starts nothing", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("Goal not reached."), says("Goal not reached.")]);
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(6);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "go-on", "goal", "goal:check", "goal:check"]);
    h.engine.setGoal(h.ada, id, null);
    expect(h.engine.isRunning(id)).toBe(false);
    expect(goalNow(h, id)).toBeNull();
    const { length } = path(h, id);
    h.engine.setGoal(h.ada, id, null);
    expect(path(h, id)).toHaveLength(length);
  });

  it("is refused in a chat, for a helper and before the first message", async () => {
    const h = await createHarness(undefined, { tools });
    const chat = h.create(), helper = h.create({ kind: "agent", helper: { kind: "scout", files: null, taskId: "a" } }), archived = h.create({ kind: "agent" }), empty = h.create({ kind: "agent" });
    h.ada.conversations.update(helper.id, { parentId: empty.id });
    h.ada.conversations.update(archived.id, { archived: true });
    for (const { id } of [chat, helper, archived]) expect(() => h.engine.setGoal(h.ada, id, goal)).toThrow("Goals are for agent work.");
    expect(() => h.engine.setGoal(h.ada, empty.id, goal)).toThrow("Say what to do first, then set the goal.");
    expect(path(h, empty.id)).toEqual([]);
    expect(h.engine.isRunning(empty.id)).toBe(false);
  });

  it("is taken by agent work that the person began with a helper of their own", async () => {
    const { h } = await without(() => [says("Hello."), says("Goal reached.")]);
    const own = { id: "one", hash: "", brief: "Look after the garden.", tools: ["write"], writes: true, model: "inherit", effort: null, mode: null, skills: [], servers: [], maxTurns: 40, notes: "", keepsNotes: false, outside: false };
    const { id } = h.create({ kind: "agent", helper: { kind: "gardener", files: null, taskId: "", own } });
    await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    expect(goalNow(h, id)).toBe(goal);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(2);
    expect(goalNow(h, id)).toBeNull();
  });

  it("is shown as the branch in force has it, and every page is told", async () => {
    const { h, id } = await without(() => [says("Hello."), says("a"), says("Goal not reached."), says("Goal not reached."), says("Hello again.")]);
    const before = await h.say(id, "hello");
    const edited = await h.engine.send(h.ada, id, { text: "make three files", attachments: [] }, { parentId: before.parentId, notices: [goalNotice(goal)] });
    await edited.finished;
    const shown = () => h.pushed.findLast((event) => event.type === "conversation.changed")?.conversation.goal;
    expect([goalNow(h, id), shown()]).toEqual([goal, goal]);
    h.engine.selectBranch(h.ada, id, before.id);
    expect([goalNow(h, id), shown()]).toEqual([null, null]);
    h.engine.selectBranch(h.ada, id, edited.event.id);
    expect([goalNow(h, id), shown()]).toEqual([goal, goal]);
    // An edit leaves the branch too, but the goal comes along, and no page sees it gone in between.
    const began = h.pushed.length;
    await (await h.engine.send(h.ada, id, { text: "hello again", attachments: [] }, { parentId: before.parentId })).finished;
    expect(new Set(h.pushed.slice(began).flatMap((event) => (event.type === "conversation.changed" ? [event.conversation.goal] : [])))).toEqual(new Set([goal]));
    expect(goalNow(h, id)).toBe(goal);
  });

  it("is kept when the message before it is answered again, and counts anew", async () => {
    const { h, id } = await without(() => [says("Hello."), says("Goal not reached."), says("Goal not reached."), says("Hello again."), says("Goal not reached."), says("Goal not reached.")]);
    const event = await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    expect(goalOn(path(h, id))).toEqual({ text: goal, checks: 2 });
    const began = h.pushed.length;
    await h.engine.regenerate(h.ada, id, event.id);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(6);
    expect(lastSent(h, 3)).toContain("The user set a goal for this work: all three files exist");
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: goalLeft });
    expect(goalNow(h, id)).toBe(goal);
    // No page saw it gone in between.
    expect(h.pushed.slice(began).flatMap((each) => (each.type === "conversation.changed" && each.conversation.goal !== goal ? [each.conversation.goal] : []))).toEqual([]);
  });

  it("is not told twice when a message after it is answered again", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal not reached."), says("Goal not reached."), says("c"), says("Goal reached.")]);
    const event = await h.say(id, "look in the other folder");
    await h.engine.regenerate(h.ada, id, event.id);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(8);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:check"]);
    expect(goalNow(h, id)).toBeNull();
  });

  it("does not come back with another answer once it was cleared", async () => {
    const { h, id } = await without(() => [says("Hello."), says("Goal not reached."), says("Goal not reached."), says("Hello again.")]);
    const event = await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    h.engine.setGoal(h.ada, id, null);
    await h.engine.regenerate(h.ada, id, event.id);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(4);
    expect(told(h, id)).toEqual([]);
    expect(goalNow(h, id)).toBeNull();
  });

  it("stays cleared when a message from before that is answered again", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal not reached."), says("Goal not reached."), says("c")]);
    const event = await h.say(id, "look in the other folder");
    h.engine.setGoal(h.ada, id, null);
    await h.engine.regenerate(h.ada, id, event.id);
    expect(goalNow(h, id)).toBeNull();
    await rests(h, id);
    expect(h.model.requests).toHaveLength(7);
    expect(lastSent(h, 6)).toContain("The user took the goal away.");
    // The two checks are from before the message.
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:clear"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "c" });
    expect(goalNow(h, id)).toBeNull();
  });

  it("does not come back when it was reached and the message is answered again", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal reached."), says("c")]);
    const event = await h.say(id, "look in the other folder");
    expect(goalNow(h, id)).toBeNull();
    await h.engine.regenerate(h.ada, id, event.id);
    await rests(h, id);
    expect(h.model.requests).toHaveLength(6);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:clear"]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "c" });
    expect(goalNow(h, id)).toBeNull();
  });

  it("an edit of an earlier message keeps a goal that was set later", async () => {
    const { h, id } = await without(() => [says("Hello."), says("Goal not reached."), says("Goal not reached."), says("Hello again."), says("Goal reached.")]);
    const event = await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    await (await h.engine.send(h.ada, id, { text: "hello again", attachments: [] }, { parentId: event.parentId })).finished;
    expect(h.model.requests).toHaveLength(5);
    expect(lastSent(h, 3)).toContain("The user set a goal for this work: all three files exist");
    expect(path(h, id).filter((each) => each.kind !== "prefix").map((each) => (each.kind === "notice" ? each.body.label : each.kind))).toEqual(["user", "goal", "assistant", "goal:check", "assistant"]);
    expect(goalNow(h, id)).toBeNull();
  });

  it("an edit of an earlier message keeps a goal cleared that was cleared later", async () => {
    const { h, id } = await withGoal([says("a"), says("Goal not reached."), says("Goal not reached."), says("b"), says("Goal not reached."), says("Goal not reached."), says("c")]);
    const event = await h.say(id, "look in the other folder");
    h.engine.setGoal(h.ada, id, null);
    await (await h.engine.send(h.ada, id, { text: "look in the first folder", attachments: [] }, { parentId: event.parentId })).finished;
    expect(h.model.requests).toHaveLength(7);
    expect(told(h, id)).toEqual(["goal", "goal:check", "goal:check", "goal:clear"]);
    expect(goalNow(h, id)).toBeNull();
  });

  it("an edit that is refused leaves the goal and the conversation as they were", async () => {
    const { h, id } = await without(() => [says("Hello."), says("Goal not reached."), says("Goal not reached.")]);
    const event = await h.say(id, "hello");
    h.engine.setGoal(h.ada, id, goal);
    await rests(h, id);
    const before = path(h, id);
    await expect(h.engine.send(h.ada, id, { text: "word ".repeat(40_000), attachments: [] }, { parentId: event.parentId })).rejects.toThrow("too long for this model's window");
    expect(path(h, id)).toEqual(before);
    expect(goalNow(h, id)).toBe(goal);
  });

  it("is refused while a summary is written", async () => {
    const { h, id } = await without(() => [says("Hello."), slow]);
    await h.say(id, "hello");
    const summary = h.engine.compactNow(h.ada, id).catch(() => undefined);
    expect(() => h.engine.setGoal(h.ada, id, goal)).toThrow("This conversation is still working.");
    await h.engine.stop(id);
    await summary;
    expect(goalNow(h, id)).toBeNull();
  });
});
