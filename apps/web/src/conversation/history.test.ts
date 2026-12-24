import type { ConversationEvent } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { buildItems, commentsWith, isAnswered, mergeEvents, offersGoOn, speakableEnd, speakableText, visiblePath, type EventOf } from "./history.ts";

const model = { connectionId: "c1", model: "m" };
let seq = 0;
const base = (id: string, parentId: string | null) => ({ id, parentId, conversationId: "conv", seq: seq++, at: "2026-12-21T10:00:00Z" });
const user = (id: string, parentId: string | null): EventOf<"user"> => ({ ...base(id, parentId), kind: "user", body: { text: id, attachments: [] } });
const assistant = (id: string, parentId: string, calls: string[] = []): EventOf<"assistant"> => ({
  ...base(id, parentId), kind: "assistant",
  body: { text: id, reasoning: "", toolCalls: calls.map((call) => ({ id: call, name: "run", arguments: "{}" })), model: "m", finish: calls.length ? "tools" : "stop" },
});
const tool = (id: string, parentId: string, callId: string): EventOf<"tool"> => ({ ...base(id, parentId), kind: "tool", body: { callId, name: "run", ok: true, text: "", summary: "" } });
const prefix = (id: string, parentId: string | null, reason: EventOf<"prefix">["body"]["reason"]): EventOf<"prefix"> => ({
  ...base(id, parentId), kind: "prefix", body: { reason, model, protocol: "tools", tokens: 1, summary: "" },
});
const shape = (events: ConversationEvent[], head: string | null) => buildItems(events, head).map((item) => `${item.type}:${item.key}`);

describe("merging events", () => {
  it("adds by id, keeps the recorded order, and keeps the array when nothing is new", () => {
    const [a, b, c] = [user("a", null), assistant("b", "a"), user("c", "b")];
    expect(mergeEvents([a, c], [b, c]).map((event) => event.id)).toEqual(["a", "b", "c"]);
    const known = [a, b];
    expect(mergeEvents(known, [b])).toBe(known);
    expect(mergeEvents([], [a, a])).toHaveLength(1);
  });
});

describe("a whole answer", () => {
  it("is the newest event, without calls and with nothing after it that the model goes on from", () => {
    const events = [user("a", null), assistant("b", "a", ["c1"]), tool("c", "b", "c1"), assistant("d", "c"), user("e", "d")];
    expect(["a", "b", "c", "d", "e", null].map((head) => isAnswered(events, head))).toEqual([false, false, false, true, false, false]);
    const hint: ConversationEvent = { ...base("f", "d"), kind: "notice", body: { label: "hint", text: "Go on." } };
    expect(isAnswered([...events.slice(0, 4), hint], "f")).toBe(false);
  });
});

describe("a reply under another name than the one asked for", () => {
  it("is noted at the step where the name changes, on the branch being shown", () => {
    const named = (id: string, parentId: string, calls: string[], answeredBy?: string) => { const event = assistant(id, parentId, calls); return { ...event, body: { ...event.body, ...(answeredBy ? { answeredBy } : {}) } }; };
    const events = [user("a", null), named("b", "a", ["1"], "other"), tool("c", "b", "1"), named("d", "c", [], "other"), user("e", "d"), named("f", "e", []), named("g", "a", [])];
    const noted = (head: string) => buildItems(events, head).flatMap((item) => (item.type === "reply" ? item.steps : [])).map((step) => (step.type === "assistant" ? step.otherName : undefined));
    expect(noted("f")).toEqual([{ name: "other", asked: "m" }, undefined, { name: "m", asked: "m" }]);
    expect(noted("g")).toEqual([undefined]);
  });
});

describe("the comments that went with a message", () => {
  const notice = (id: string, parentId: string, label: string): EventOf<"notice"> => ({ ...base(id, parentId), kind: "notice", body: { label, text: "" } });
  it("are found behind other things the model was told, on any branch, and only for that message", () => {
    const events = [user("a", null), notice("b", "a", "mode"), notice("c", "b", "comments:3"), assistant("d", "c"), user("e", "d"), user("f", null)];
    expect(["a", "e", "f"].map((id) => commentsWith(events, id))).toEqual([3, 0, 0]);
  });
});

describe("the visible branch", () => {
  it("runs from the head up, and stops at a missing parent or a loop", () => {
    const events = [user("a", null), assistant("b", "a"), assistant("c", "a")];
    expect(visiblePath(events, "c").map((event) => event.id)).toEqual(["a", "c"]);
    expect(visiblePath(events, null)).toEqual([]);
    expect(visiblePath([assistant("x", "gone")], "x")).toHaveLength(1);
    expect(visiblePath([assistant("x", "y"), assistant("y", "x")], "x")).toHaveLength(2);
  });

  it("offers versions of an edited message, including the first one", () => {
    const events = [user("a", null), assistant("b", "a"), user("a2", null), assistant("b2", "a2")];
    const [first, second] = buildItems(events, "b2");
    expect(first).toMatchObject({ type: "user", versions: { index: 1, ids: ["a", "a2"] } });
    expect(second).toMatchObject({ type: "reply", versions: null });
  });

  it("offers versions of a regenerated reply, also when the new branch starts with a hidden prefix", () => {
    const events = [prefix("p", null, "start"), user("a", "p"), assistant("b", "a"), prefix("p2", "a", "model"), assistant("b2", "p2")];
    expect(buildItems(events, "b").at(-1)).toMatchObject({ type: "reply", versions: { index: 0, ids: ["b", "p2"] } });
    expect(shape(events, "b2")).toEqual(["user:a", "marker:p2", "reply:b2"]);
    expect(buildItems(events, "b2").at(-1)).toMatchObject({ versions: { index: 1, ids: ["b", "p2"] } });
  });
});

describe("grouping", () => {
  it("puts tool calls, their results and later steps in one reply", () => {
    const events = [user("a", null), assistant("b", "a", ["1", "2"]), tool("t1", "b", "1"), tool("t2", "t1", "2"), assistant("c", "t2")];
    const items = buildItems(events, "c");
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ type: "reply", userEventId: "a", last: { id: "c" }, versions: null });
    expect(items[1]?.type === "reply" && items[1].steps[0]).toMatchObject({ tools: [{ result: { id: "t1" } }, { result: { id: "t2" } }] });
  });

  it("leaves a call without a result pending, and shows markers in place", () => {
    const events = [user("a", null), assistant("b", "a", ["1"]), prefix("p", "b", "compaction"), user("d", "p")];
    const items = buildItems(events, "d");
    expect(items.map((item) => item.type)).toEqual(["user", "reply", "user"]);
    expect(items[1]?.type === "reply" && items[1].steps.map((step) => step.type)).toEqual(["assistant", "marker"]);
    expect(items[1]?.type === "reply" && items[1].steps[0]).toMatchObject({ tools: [{ result: null }] });
  });
});

describe("a picture that the model program refused", () => {
  it("is known to the messages of the branch on which that was said, and to no other", () => {
    const refusal: ConversationEvent = { ...base("n", "a"), kind: "notice", body: { label: "picture-refused", text: "x", pictures: ["photo"] } };
    const events = [user("a", null), refusal, assistant("b", "n"), assistant("b2", "a")];
    const refusedOn = (head: string) => buildItems(events, head).flatMap((item) => (item.type === "user" ? [...item.refused] : []));
    expect(refusedOn("b")).toEqual(["photo"]);
    expect(refusedOn("b2")).toEqual([]);
  });
});

describe("markers", () => {
  it("never shows hints", () => {
    const hint: ConversationEvent = { ...base("h", "a"), kind: "notice", body: { label: "hint", text: "x" } };
    expect(shape([user("a", null), hint, assistant("b", "h")], "b")).toEqual(["user:a", "reply:b"]);
  });
  it("stand alone after a finished reply", () => {
    const events = [user("a", null), assistant("b", "a"), prefix("p", "b", "compaction"), user("d", "p")];
    expect(shape(events, "d")).toEqual(["user:a", "reply:b", "marker:p", "user:d"]);
  });
});

describe("text for screen readers", () => {
  it("waits for the end of a sentence or line", () => {
    expect(speakableEnd("One. Two", 0)).toBe(5);
    expect(speakableEnd("One. Two", 5)).toBe(-1);
    expect(speakableEnd("One. Two! Three", 5)).toBe(10);
    expect(speakableEnd("version 1.5", 0)).toBe(-1);
  });
  it("leaves out code and marks", () => {
    expect(speakableText('Press <kbd>Esc</kbd> <img src="x"> if a < b', "")).toBe("Press Esc  if a < b");
    expect(speakableText("one <<b>script>two<</b>/script> three", "")).toBe("one two three");
    expect(speakableText(`one ${"<b".repeat(40)}${">".repeat(40)} two`, "")).not.toMatch(/<\/?[a-z][^>]*>/i);
    expect(speakableText(`${"<".repeat(40)}${"b>".repeat(40)}two`, "")).toBe("two");
    expect(speakableText("# Title\n**bold** [link](https://a.b)\n```js\nx()\n```\nend", "Code block.")).toBe("Title\nbold link\nCode block.\nend");
  });
});

describe("a reply that the server paused", () => {
  it("offers to go on, after a number of steps and with a goal not reached", () => {
    expect(offersGoOn("stopped", 'Paused after 40 steps. Send a message to let it continue, or choose "Go on".')).toBe(true);
    expect(offersGoOn("stopped", 'Paused with the goal not reached. Say what to do differently, or choose "Go on".')).toBe(true);
    expect(offersGoOn("stopped", undefined)).toBe(false);
    expect(offersGoOn("failed", "Paused with the goal not reached.")).toBe(false);
  });
});
