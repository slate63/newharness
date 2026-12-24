import { describe, expect, it } from "vitest";
import { ConversationEvent } from "./entities.ts";

const base = { id: "e1", conversationId: "c1", seq: 1, parentId: null, at: "2026-12-24T10:00:00.000Z" };
const notice = (goal: string) => ({ ...base, kind: "notice", body: { text: "The goal", label: "goal", goal } });
const user = (atOnce: number) => ({ ...base, kind: "user", body: { text: "Look around", attachments: [], swarm: { atOnce } } });

describe("a goal and a swarm in the history", () => {
  it("keeps a condition of at most 2,000 characters on a notice", () => {
    expect(ConversationEvent.parse(notice("x".repeat(2000)))).toMatchObject({ body: { goal: "x".repeat(2000) } });
    expect(ConversationEvent.safeParse(notice("x".repeat(2001))).success).toBe(false);
  });

  it("keeps how many helpers a message asked for at once, which is one or more", () => {
    expect(ConversationEvent.parse(user(1))).toMatchObject({ body: { swarm: { atOnce: 1 } } });
    expect(ConversationEvent.safeParse(user(0)).success).toBe(false);
  });
});
