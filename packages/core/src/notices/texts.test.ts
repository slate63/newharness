import type { ConversationEvent, PendingRequest } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { asked, beginningOf, jobEnded, onlyFixedWords, oneLine, runEnded } from "./texts.ts";

const began = Date.parse("2026-12-22T10:00:00.000Z");
let seq = 0;
const event = (kind: string, body: object, at = "2026-12-22T10:00:07.000Z") => ({ id: `e${++seq}`, conversationId: "c", seq, parentId: null, at, kind, body }) as unknown as ConversationEvent;
const said = (body: object, at?: string) => event("assistant", { text: "", reasoning: "", toolCalls: [], model: "m", ...body }, at);

describe("how a reply ended", () => {
  it.each([
    ["finished", said({ text: "# Hello\n\nIt is **done**.", finish: "stop" }), null, { state: "The reply is ready.", text: "Hello It is done." }],
    ["cut at the length limit", said({ text: "And then", finish: "length", problem: "The reply reached its length limit." }), null, { state: "The reply was cut off. Open it to go on.", text: "" }],
    ["failed", said({ finish: "failed", problem: "The model backend refused the request: no." }), null, { state: "The reply stopped: The model backend refused the request: no.", text: "" }],
    ["paused after a number of steps", said({ finish: "stopped", problem: "Paused after 40 steps. Send a message to let it continue." }), 40, { state: "Paused after 40 steps. Open it to go on.", text: "" }],
    ["stopped by a full disk", said({ finish: "stopped", problem: "The disk is full." }), null, { state: "The reply stopped: The disk is full.", text: "" }],
    ["ended without a word of why", said({ finish: "failed" }), null, { state: "The reply stopped.", text: "" }],
    ["finished without a text", said({ finish: "stop" }), null, { state: "The reply is ready.", text: "" }],
  ])("%s", (_name, last, limit, expected) => { expect(runEnded([event("user", { text: "go" }), last], began, limit)).toEqual(expected); });

  it("is not told from an earlier reply when this one left nothing", () => {
    const path = [said({ text: "Old news.", finish: "stop" }, "2026-12-22T09:00:00.000Z"), event("user", { text: "again" })];
    expect(runEnded(path, began, null)).toEqual({ state: "The reply stopped.", text: "" });
  });
  it("counts what came before messages that were left unread", () => {
    expect(runEnded([said({ finish: "failed", problem: "No model." }), event("user", { text: "more" })], began, null).state).toBe("The reply stopped: No model.");
  });
});

describe("what a card asks", () => {
  const request = (body: object) => ({ id: "r", conversationId: "c", ...body }) as unknown as PendingRequest;
  it("is a question or a decision", () => {
    expect(asked(request({ kind: "question", question: "Red or blue?", options: [] }))).toEqual({ kind: "question", state: "It has a question for you.", text: "Red or blue?" });
    expect(asked(request({ kind: "permission", title: "Run a command" }))).toEqual({ kind: "approval", state: "It needs your decision.", text: "Run a command" });
    expect(asked(request({ kind: "form", message: "Fill this in" }))).toEqual({ kind: "approval", state: "It needs your decision.", text: "Fill this in" });
  });
});

it("says how a job ended", () => {
  expect(jobEnded("finished", { summary: "All *painted*.", problem: "" })).toEqual({ state: "The job is finished.", text: "All painted." });
  expect(jobEnded("paused", { summary: "", problem: "Stopped." })).toEqual({ state: "The job is paused: Stopped.", text: "" });
  expect(jobEnded("failed", { summary: "", problem: "No model." })).toEqual({ state: "The job failed: No model.", text: "" });
});

describe("plain text", () => {
  it("has no control characters, line ends or marks that turn the direction of writing", () => {
    expect(oneLine("a\u0000b\r\nc\u2028d\u001b[31me\u202Ef\u2066g", 200)).toBe("a b c d [31me f g");
  });
  it("is cut to its length without breaking a character in two", () => {
    expect(oneLine("x".repeat(300), 120)).toHaveLength(120);
    expect(oneLine(`${"x".repeat(119)}😀tail`, 120)).toBe("x".repeat(119));
  });
  it("leaves Markdown out of the beginning of a reply", () => {
    expect(beginningOf("> ## Plan\n\n- [ ] one\n- **two** and `three`\n1. see [the page](https://a.example/x) ![a cat](cat.png)\n\n```js\nlet a_b = 1;\n```\n~~old~~ __new__ snake_case_name 2 * 3 * 4")).toBe(
      "Plan one two and three see the page a cat let a_b = 1; old new snake_case_name 2 * 3 * 4",
    );
    expect(beginningOf("word ".repeat(100))).toHaveLength(139);
    expect(beginningOf("[".repeat(100_000))).toHaveLength(140);
  });
});

it("says of a private conversation nothing but fixed words", () => {
  const notice = { conversationId: "c", title: "My secret", state: "The reply stopped: secret", text: "secret" };
  expect(onlyFixedWords({ ...notice, kind: "reply" })).toEqual({ kind: "reply", conversationId: "c", title: "NewHarness", state: "A reply is ready.", text: "" });
  for (const kind of ["question", "approval", "pull"] as const) expect(onlyFixedWords({ ...notice, kind })).toEqual({ kind, conversationId: "c", title: "NewHarness", state: "A conversation needs you.", text: "" });
});
