import type { Conversation } from "@newharness/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError } from "../protocol-client.ts";
import { call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { draftOf, drafts } from "../state/drafts.ts";
import { chatCommand } from "./chat-command.ts";
import { earlyGoal, goalCommand } from "./goal-command.ts";

vi.mock("../state/calls.ts", async (original) => ({ ...(await original<object>()), call: vi.fn(() => Promise.resolve({})) }));

const show = vi.fn();
const has = (change: Partial<Conversation>): void => conversations.set((state) => ({ ...state, byId: { c: { kind: "agent", archived: false, goal: null, ...change } as Conversation } }));
/** Runs what `/goal …` does with what was typed. */
const typed = (text: string): Promise<unknown> => goalCommand("c", chatCommand(text, [])!.rest, show);
const textOf = (): string => draftOf(drafts.get(), "c").text;

beforeEach(() => {
  vi.mocked(call).mockClear();
  show.mockClear();
  drafts.set({});
  has({});
});

describe("/goal in a conversation", () => {
  it("shows the goal, or that there is none", async () => {
    await typed("/goal");
    has({ goal: "all tests pass" });
    await typed("/goal");
    expect(show.mock.calls).toEqual([["info", "No goal is set."], ["info", "Goal: all tests pass"]]);
    expect(call).not.toHaveBeenCalled();
  });
  it("says that goals are for agent work in a chat and in archived work", async () => {
    has({ kind: "chat" });
    await typed("/goal");
    has({ archived: true, goal: "all tests pass" });
    await typed("/goal");
    expect(show.mock.calls).toEqual([["error", "Goals are for agent work."], ["error", "Goals are for agent work."]]);
  });
  it("sends the condition trimmed, and null for clear", async () => {
    await typed("/goal   all tests pass  ");
    await typed("/goal clear");
    expect(vi.mocked(call).mock.calls).toEqual([["conversations.setGoal", { id: "c", goal: "all tests pass" }], ["conversations.setGoal", { id: "c", goal: null }]]);
    expect(show).not.toHaveBeenCalled();
  });
  it("clears however the word is written, but only when it stands alone", async () => {
    for (const text of ["/goal Clear", "/goal CLEAR", "/goal Clear the table"]) await typed(text);
    expect(vi.mocked(call).mock.calls.map(([, params]) => params)).toEqual([{ id: "c", goal: null }, { id: "c", goal: null }, { id: "c", goal: "Clear the table" }]);
  });
  it("sends nothing that is too long, and gives the text back", async () => {
    const long = "a".repeat(2001);
    await typed(`/goal ${long}`);
    expect(call).not.toHaveBeenCalled();
    expect(show.mock.calls).toEqual([["error", "A goal has at most 2,000 characters."]]);
    expect(textOf()).toBe(`/goal ${long}`);
  });
  it("shows why the server refused, and gives the text back", async () => {
    vi.mocked(call).mockRejectedValueOnce(new RequestError("conflict", "Say what to do first, then set the goal."));
    await typed("/goal all tests pass");
    expect(show.mock.calls).toEqual([["error", "Say what to do first, then set the goal."]]);
    expect(textOf()).toBe("/goal all tests pass");
  });
});

describe("/goal before there is a conversation", () => {
  it("is not sent, and says why", () => {
    expect(earlyGoal(chatCommand("/goal all tests pass", []), false)).toBe("Goals are for agent work.");
    expect(earlyGoal(chatCommand("/goal", []), true)).toBe("Say what to do first, then set the goal.");
  });
  it("leaves every other message alone", () => {
    for (const text of ["/compact", "/context", "/swarm x", "a goal"]) expect(earlyGoal(chatCommand(text, []), false), text).toBeNull();
    expect(earlyGoal(chatCommand("/goal x", ["goal"]), false)).toBeNull();
  });
});
