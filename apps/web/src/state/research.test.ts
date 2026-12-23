import type { Research } from "@newharness/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestError } from "../protocol-client.ts";
import { announcements } from "./announcer.ts";
import { addSources, draftOf, drafts, newChat } from "./drafts.ts";
import { dismissResearch, loadResearch, putResearch, research, researchInNewChat, sayOnce, shownOf } from "./research.ts";
import { client } from "./session.ts";

const one = (id: string, change: Partial<Research> = {}): Research => ({
  id, conversationId: "c", question: "Where do herons live?", size: "short", useProject: false, state: "running", step: "read", plan: null, position: null,
  counts: { searches: 0, pages: 0, facts: 0, sections: 0, sectionsDone: 0, removed: 0 }, limits: { searches: 6, pages: 8, minutes: 10 }, reportItemId: null, problem: "", createdAt: "2026-12-23T10:00:00.000Z", endedAt: null, ...change,
});
const ended = (id: string, state: Research["state"], endedAt: string, createdAt = "2026-12-23T10:00:00.000Z") => one(id, { state, endedAt, createdAt });
const ids = (list: Research[]) => list.map(({ id }) => id);
afterEach(() => { vi.restoreAllMocks(); research.set({ list: null, dismissed: [], plans: {} }); announcements.set({ list: [] }); });

it("shows what is under way in this chat, the oldest first, and nothing of another chat", () => {
  const list = [one("late", { createdAt: "2026-12-23T11:00:00.000Z", state: "queued" }), one("early"), one("other", { conversationId: "d" })];
  expect(ids(shownOf({ list, dismissed: [] }, "c", null))).toEqual(["early", "late"]);
  expect(shownOf({ list: null, dismissed: [] }, "c", null)).toEqual([]);
});

it("shows how the last one ended until the person asks something else or closes it", () => {
  const list = [ended("old", "failed", "2026-12-23T10:05:00.000Z"), ended("new", "finished", "2026-12-23T10:30:00.000Z", "2026-12-23T10:10:00.000Z")];
  expect(ids(shownOf({ list, dismissed: [] }, "c", null))).toEqual(["new"]);
  expect(ids(shownOf({ list, dismissed: [] }, "c", "2026-12-23T10:20:00.000Z"))).toEqual(["new"]);
  expect(shownOf({ list, dismissed: [] }, "c", "2026-12-23T10:31:00.000Z")).toEqual([]);
  expect(shownOf({ list, dismissed: ["new"] }, "c", null)).toEqual([]);
  expect(shownOf({ list: [ended("gone", "cancelled", "2026-12-23T10:05:00.000Z")], dismissed: [] }, "c", null)).toEqual([]);
});

it("shows one again that was closed and then taken up", () => {
  research.set({ list: [ended("a", "failed", "2026-12-23T10:05:00.000Z")], dismissed: [], plans: {} });
  dismissResearch("a");
  putResearch(one("a"));
  putResearch(ended("a", "failed", "2026-12-23T10:09:00.000Z"));
  expect(ids(shownOf(research.get(), "c", null))).toEqual(["a"]);
});

it("replaces what it knew with what the server says after a break", async () => {
  putResearch(one("gone"));
  vi.spyOn(client, "request").mockResolvedValue([one("here")] as never);
  await loadResearch();
  expect(ids(research.get().list ?? [])).toEqual(["here"]);
});

it("says each step once, however often the numbers change", () => {
  sayOnce("a", "read", "Reading pages");
  sayOnce("a", "read", "Reading pages");
  sayOnce("a", "write", "Writing");
  expect(announcements.get().list.map(({ text }) => text)).toEqual(["Reading pages", "Writing"]);
});

describe("research in a chat that is made for it", () => {
  const chat = { kind: "chat", effort: "high", instructions: "Write in Norwegian.", web: true, projectId: "p" } as const;
  const ask = { question: "Where do herons live?", size: "short", askFirst: true } as const;
  const answers = (start: () => Promise<unknown>) => {
    const asked: [string, unknown][] = [];
    vi.spyOn(client, "request").mockImplementation(((method: string, params: unknown) => {
      asked.push([method, params]);
      return method === "conversations.create" ? Promise.resolve({ id: "c" }) : method === "research.start" ? start() : Promise.resolve({ id: "uploaded" });
    }) as never);
    return asked;
  };
  const file = { name: "a.txt", source: { type: "resource", connectorId: "x", uri: "u" } } as const;
  afterEach(() => { drafts.set({}); });

  it("begins the chat as the person set it up, and the files wait in its message box", async () => {
    const asked = answers(() => Promise.resolve(one("r")));
    addSources(newChat, [file]);
    expect(await researchInNewChat(chat, ask)).toMatchObject({ id: "r", conversationId: "c" });
    expect(asked.slice(0, 2)).toEqual([["conversations.create", chat], ["research.start", { ...ask, conversationId: "c" }]]);
    expect(draftOf(drafts.get(), newChat).files).toEqual([]);
    await vi.waitFor(() => expect(draftOf(drafts.get(), "c").files).toMatchObject([{ name: "a.txt", uploaded: { id: "uploaded" } }]));
    expect(asked).toContainEqual(["connectors.attachResource", { id: "x", uri: "u", conversationId: "c" }]);
  });
  it("leaves no empty chat behind when it is refused, and the files where they were", async () => {
    const asked = answers(() => Promise.reject(new RequestError("unavailable", "Research needs a larger model.")));
    addSources(newChat, [file]);
    await expect(researchInNewChat(chat, ask)).rejects.toThrow("Research needs a larger model.");
    expect(asked.at(-1)).toEqual(["conversations.delete", { id: "c" }]);
    expect(draftOf(drafts.get(), newChat).files).toHaveLength(1);
  });
  it("keeps the chat when only the answer was lost, because research may be at work there", async () => {
    const asked = answers(() => Promise.reject(new RequestError("disconnected", "")));
    await expect(researchInNewChat(chat, ask)).rejects.toThrow();
    expect(asked.map(([method]) => method)).not.toContain("conversations.delete");
  });
});
