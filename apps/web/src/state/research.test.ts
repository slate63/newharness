import type { Research } from "@newharness/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { announcements } from "./announcer.ts";
import { dismissResearch, loadResearch, putResearch, research, sayOnce, shownOf } from "./research.ts";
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
