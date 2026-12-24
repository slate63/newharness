import type { Conversation, ConversationEvent } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { groupConversations } from "./conversations.ts";
import { addDeltas, applyEvent, type OpenConversation } from "./open-conversation.ts";
import { parseRoute, routeAddress } from "./route.ts";

const notice: ConversationEvent = { id: "n", conversationId: "c", seq: 2, parentId: null, at: "", kind: "notice", body: { text: "", label: "" } };
const reply: ConversationEvent = { id: "r", conversationId: "c", seq: 3, parentId: "n", at: "", kind: "assistant", body: { text: "Hi", reasoning: "", toolCalls: [], model: "m", finish: "stop" } };

describe("live events", () => {
  const streaming: OpenConversation = { id: "c", status: "ready", problem: null, events: [], head: null, pending: [], context: null, suggested: [], todo: [], background: [], jobId: null, partial: { text: "H", reasoning: "", tool: "", output: "" } };
  it("adds streamed pieces to the right part", () => {
    expect(addDeltas(null, [{ part: "reasoning", text: "a" }, { part: "text", text: "b" }, { part: "text", text: "c" }])).toEqual({ text: "bc", reasoning: "a", tool: "", output: "" });
  });
  it("drops the streamed text when the finished reply arrives, not before", () => {
    const after = applyEvent(streaming, notice, "n");
    expect(after.partial?.text).toBe("H");
    expect(applyEvent(after, reply, "r")).toMatchObject({ partial: null, head: "r", events: [{ id: "n" }, { id: "r" }] });
  });
});

describe("the conversation list", () => {
  const make = (id: string, updatedAt: string, change: Partial<Conversation> = {}): Conversation => ({
    id, version: 1, kind: "chat", title: id, pinned: false, archived: false, incognito: false, projectId: null, workspaceId: null, model: { connectionId: "c", model: "m" }, nextModel: null,
    window: "chat", effort: "off", mode: "ask", instructions: "", skills: [], createdAt: updatedAt, updatedAt, activity: "idle", goal: null, ...change,
  });
  it("groups by pin and day, newest first, without archived ones", () => {
    const now = new Date(2026, 11, 21, 15);
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
    const groups = groupConversations([make("old", at(20, 9)), make("a", at(21, 9)), make("b", at(21, 10)), make("pin", at(1, 1), { pinned: true }), make("gone", at(21, 9), { archived: true }), make("job", at(21, 9), { kind: "agent", isJob: true })], now);
    expect(groups.map((group) => [group.key, group.list.map((each) => each.id)])).toEqual([["pinned", ["pin"]], ["today", ["b", "a"]], ["earlier", ["old"]]]);
  });
});

describe("addresses", () => {
  it("round-trips, and falls back to a new chat or the first settings screen", () => {
    expect(parseRoute(routeAddress({ screen: "conversation", id: "a/b" }))).toEqual({ screen: "conversation", id: "a/b" });
    expect(parseRoute(routeAddress({ screen: "skills", id: "user::tea" }))).toEqual({ screen: "skills", id: "user::tea" });
    for (const route of [{ screen: "new", projectId: "p1" }, { screen: "project", id: "p1" }, { screen: "memory" }, { screen: "agent" }, { screen: "agent", workspaceId: "w1" }, { screen: "agent", projectId: "p1" }, { screen: "agent", workspaceId: "w1", projectId: "p1" }, { screen: "jobs" }, { screen: "workspaces", id: "w1" }, { screen: "connectors", id: "c1" }, { screen: "connectors", id: null }, { screen: "skills", id: "project:p1:tea", projectId: "p1" }] as const) expect(parseRoute(routeAddress(route))).toEqual(route);
    expect(routeAddress({ screen: "connectors", id: "c1" })).toBe("#/mcp/c1");
    expect(parseRoute("#/connectors")).toEqual({ screen: "connectors", id: null });
    expect(parseRoute("#/connectors/c1")).toEqual({ screen: "connectors", id: "c1" });
    expect(parseRoute("#/skills")).toEqual({ screen: "skills", id: null });
    expect(parseRoute("#/settings/nonsense")).toEqual({ screen: "settings", section: "general" });
    expect(parseRoute("#/settings")).toEqual({ screen: "settings", section: null });
    expect(routeAddress({ screen: "settings", section: null })).toBe("#/settings");
    expect(parseRoute("")).toEqual({ screen: "new" });
  });
});
