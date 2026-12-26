import { describe, expect, it } from "vitest";
import { ConversationEvent } from "./entities.ts";
import { FromHolder, holderResults, HolderCall, ToHolder } from "./holder.ts";

const base = { id: "e1", conversationId: "c1", seq: 1, parentId: null, at: "2026-12-24T10:00:00.000Z" };
const notice = (goal: string) => ({ ...base, kind: "notice", body: { text: "The goal", label: "goal", goal } });
const user = (atOnce: number) => ({ ...base, kind: "user", body: { text: "Look around", attachments: [], swarm: { atOnce } } });

describe("a goal and a swarm in the history", () => {
  it("keeps a condition of at most 20,000 characters on a notice", () => {
    expect(ConversationEvent.parse(notice("x".repeat(20_000)))).toMatchObject({ body: { goal: "x".repeat(20_000) } });
    expect(ConversationEvent.safeParse(notice("x".repeat(20_001))).success).toBe(false);
  });

  it("keeps how many helpers a message asked for at once, which is one or more", () => {
    expect(ConversationEvent.parse(user(1))).toMatchObject({ body: { swarm: { atOnce: 1 } } });
    expect(ConversationEvent.safeParse(user(0)).success).toBe(false);
  });
});

describe("an errand in a browser window of the desktop app", () => {
  it("asks for no more than the few acts there are, and gets a view back", () => {
    const act = { do: "browse.act", errandId: "e1", view: 1, act: "ask", n: 0, text: "Which size?" };
    expect(HolderCall.safeParse(act).success).toBe(true);
    expect(HolderCall.safeParse({ ...act, act: "run" }).success).toBe(false);
    const view = { view: 1, address: "https://shop.example/", title: "Shop", part: 1, parts: 1, elements: [], text: "Shoes" };
    expect(holderResults["browse.act"].safeParse({ ...view, said: "x".repeat(200) }).success).toBe(true);
    expect(holderResults["browse.act"].safeParse({ ...view, said: "x".repeat(201) }).success).toBe(false);
  });

  it("changes nothing for a side that does not know it", () => {
    expect(ToHolder.safeParse({ type: "welcome", deviceId: "d1" }).success).toBe(true);
    expect(FromHolder.safeParse({ type: "here", appVersion: "0.1.0", platform: "linux-x64", abilities: ["commands"], folders: [], last: {} }).success).toBe(true);
  });
});
