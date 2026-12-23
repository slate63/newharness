import type { LibraryEntry, PanelItem } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idOf, joinPages, library, look, more, noFilters, setFilters, withItem } from "./library.ts";
import { client } from "./session.ts";

const day = (number: number): string => `2026-12-${String(number).padStart(2, "0")}T10:00:00.000Z`;
const item = (id: string, at: number, over: Partial<PanelItem> = {}): PanelItem => ({ id, conversationId: "chat", type: "markdown", title: id, language: "", versions: [], updatedAt: day(at), bytes: 1, ...over }) as PanelItem;
const entry = (id: string, at: number): LibraryEntry => ({ kind: "item", item: item(id, at), start: "", chat: "Trip", projectId: "p", kept: false });
const file = (id: string, at: number): LibraryEntry => ({ kind: "file", source: "made", id, name: id, mediaType: "text/csv", bytes: 1, at: day(at), conversationId: "chat", chat: "Trip", projectId: null });
const ids = (entries: LibraryEntry[] | null): string[] => (entries ?? []).map(idOf);

describe("the first page anew", () => {
  const old = { entries: [entry("d", 9), file("c", 8), entry("b", 7), file("a", 6)], next: "after a" };
  it("keeps the later pages below it", () => {
    const { entries, next } = joinPages(old, { entries: [entry("e", 10), entry("d", 9), file("c", 8)], next: "after c" });
    expect(ids(entries)).toEqual(["e", "d", "c", "b", "a"]);
    expect(next).toBe("after a");
  });
  it("drops what is gone from its own part", () => {
    expect(ids(joinPages(old, { entries: [entry("d", 9), entry("b", 7)], next: "after b" }).entries)).toEqual(["d", "b", "a"]);
  });
  it("stands alone when it is all there is, or when something could be missing between", () => {
    const whole = { entries: [entry("d", 9)], next: null };
    expect(joinPages(old, whole)).toBe(whole);
    const far = { entries: [entry("z", 20), entry("y", 19)], next: "after y" };
    expect(joinPages(old, far)).toBe(far);
    // An old entry with a new change says nothing about what lies between.
    const touched = { entries: [entry("z", 20), entry("b", 19)], next: "after b" };
    expect(joinPages(old, touched)).toBe(touched);
  });
});

describe("a change of a listed item", () => {
  it("puts it in its place by time", () => {
    const [first] = withItem([entry("b", 7), entry("a", 6)], item("a", 8, { title: "New name" }));
    expect(first).toMatchObject({ item: { title: "New name" }, chat: "Trip", projectId: "p", kept: false });
  });
  it("notices that the item stays without its chat", () => {
    expect(withItem([entry("a", 6)], item("a", 6, { conversationId: "elsewhere" }))[0]).toMatchObject({ kept: true, projectId: null });
  });
});

describe("the list", () => {
  type Asked = { params: Record<string, unknown>; answer: (entries: LibraryEntry[], next?: string | null) => void };
  const asked: Asked[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    asked.length = 0;
    library.set({ filters: noFilters, listed: null, entries: null, next: null, problem: null, opened: null, missing: null });
    vi.spyOn(client, "request").mockImplementation(((_method: string, params: Record<string, unknown>) => new Promise((resolve) => { asked.push({ params, answer: (entries, next = null) => resolve({ entries, next }) }); })) as never);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("asks once for what is typed in a row, and shows no answer to an earlier question", async () => {
    const first = look();
    setFilters({ query: "b" });
    setFilters({ query: "budget " });
    await vi.runAllTimersAsync();
    expect(asked.map(({ params }) => params)).toEqual([{}, { query: "budget" }]);
    asked[1]!.answer([entry("found", 5)]);
    asked[0]!.answer([entry("other", 6)]);
    await first;
    await vi.runAllTimersAsync();
    expect(ids(library.get().entries)).toEqual(["found"]);
  });

  it("asks by kind and by project, also for those without one", async () => {
    setFilters({ kind: "sheet", project: "none" });
    await vi.runAllTimersAsync();
    setFilters({ kind: null, project: { id: "p" } });
    await vi.runAllTimersAsync();
    expect(asked.map(({ params }) => params)).toEqual([{ kinds: ["sheet"], projectId: null }, { projectId: "p" }]);
  });

  it("adds a page once, and none that belongs to other filters", async () => {
    const loading = look();
    asked[0]!.answer([entry("b", 7), entry("a", 6)], "after a");
    await loading;
    const adding = more();
    expect(asked[1]!.params).toEqual({ after: "after a" });
    asked[1]!.answer([entry("a", 6), entry("z", 5)], "after z");
    await adding;
    expect(ids(library.get().entries)).toEqual(["b", "a", "z"]);
    const late = more();
    setFilters({ kind: "sheet" });
    await vi.runAllTimersAsync();
    asked[3]!.answer([entry("s", 4)]);
    await vi.runAllTimersAsync();
    asked[2]!.answer([entry("y", 3)]);
    await late;
    expect(ids(library.get().entries)).toEqual(["s"]);
  });
});
