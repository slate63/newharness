import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import { sha256 } from "../storage/ids.ts";
import { largestItem, Panel } from "./panel.ts";

let h: Awaited<ReturnType<typeof createHarness>>;
let panel: Panel;
let chat: string;
/** Chats that hold text the person did not write, and those that hold text from the web. */
const outside = new Set<string>();
const web = new Set<string>();
beforeAll(async () => { h = await createHarness(); });
beforeEach(() => {
  panel = new Panel();
  panel.holdsOutside = (_space, id) => outside.has(id);
  panel.holdsWeb = (_space, id) => web.has(id);
  chat = h.create().id;
});
afterEach(() => { vi.useRealTimers(); });

const input = (content: string) => ({ type: "markdown" as const, title: "Plan", content, language: "" });
const text = (id: string, version?: number, conversationId = chat) => panel.content(h.ada, conversationId, id, version).content;
const newest = (id: string, conversationId = chat) => panel.content(h.ada, conversationId, id).hash;
const folder = (id: string, conversationId = chat) => join(h.ada.conversationFolder(conversationId), "panel", id);
const save = (id: string, content: string) => panel.save(h.ada, chat, id, newest(id), { content });
const row = (id: string) => h.ada.db.get("SELECT outside, copied, web_text, data_open FROM panel_items WHERE id = ?", id);
const files = (id: string) => readdirSync(folder(id)).map(Number).sort((a, b) => a - b);

describe("saving by hand", () => {
  it("is refused when the newest text is another, and then changes nothing", () => {
    const { id } = panel.create(h.ada, chat, input("one"));
    const old = newest(id);
    panel.update(h.ada, chat, id, "two");
    const before = panel.get(h.ada, chat, id);
    for (const change of [{ content: "mine" }, { changes: [[0, 1, "x"]] as [number, number, string][] }]) {
      expect(() => panel.save(h.ada, chat, id, old, change)).toThrow(expect.objectContaining({ code: "conflict" }));
    }
    expect(panel.get(h.ada, chat, id)).toEqual(before);
    expect([text(id, 1), text(id, 2), files(id)]).toEqual(["one", "two", [1, 2]]);
  });
  it("goes on with the version the person began, until the assistant knows it", () => {
    const { id } = panel.create(h.ada, chat, input("made"));
    for (const typed of ["a", "ab", "abc"]) save(id, typed);
    expect(panel.get(h.ada, chat, id).versions.map(({ number, by }) => [number, by])).toEqual([[1, "model"], [2, "user"]]);
    expect([text(id, 1), text(id), files(id)]).toEqual(["made", "abc", [1, 2]]);
    panel.markSeen(h.ada, chat, id, 2);
    expect(save(id, "abcd").versions).toHaveLength(3);
    expect([text(id, 2), text(id)]).toEqual(["abc", "abcd"]);
  });
  it("begins another version ten minutes after the last one began, however often it was saved meanwhile", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { id } = panel.create(h.ada, chat, input("made"));
    save(id, "a");
    vi.advanceTimersByTime(9 * 60_000);
    expect(save(id, "ab").versions).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(save(id, "abc").versions).toHaveLength(3);
  });
  it("does nothing when the text is the same, also for an older item with other line ends", () => {
    const { id } = panel.create(h.ada, chat, input("one\ntwo"));
    const before = panel.get(h.ada, chat, id);
    expect(save(id, "one\ntwo")).toEqual(before);
    writeFileSync(join(folder(id), "1"), "one\r\ntwo");
    h.ada.db.run("UPDATE panel_versions SET hash = ? WHERE item_id = ?", sha256("one\r\ntwo"), id);
    expect([text(id), newest(id)]).toEqual(["one\ntwo", sha256("one\r\ntwo")]);
    expect(panel.stored(h.ada, chat, id).content).toBe("one\r\ntwo");
    expect(save(id, "one\r\ntwo").versions).toHaveLength(1);
    expect(panel.save(h.ada, chat, id, newest(id), { changes: [[4, 7, "2"]] }).versions).toHaveLength(2);
    expect(text(id)).toBe("one\n2");
  });
  it("takes changes by their places, and refuses those that do not fit", () => {
    const { id } = panel.create(h.ada, chat, input("The budget is 900 euros."));
    panel.save(h.ada, chat, id, newest(id), { changes: [[0, 3, "Our"], [14, 17, "1,100\r\n"]] });
    expect(text(id)).toBe("Our budget is 1,100\n euros.");
    for (const changes of [[[5, 6, ""], [0, 1, ""]], [[0, 5, ""], [4, 6, ""]], [[0, 9999, ""]]] as [number, number, string][][]) {
      expect(() => panel.save(h.ada, chat, id, newest(id), { changes })).toThrow(expect.objectContaining({ code: "invalid", message: "That change does not fit the text." }));
    }
    expect(files(id)).toEqual([1, 2]);
  });
  it("never replaces what the model wrote or what the person made the newest before", () => {
    const { id } = panel.create(h.ada, chat, input("one"));
    panel.update(h.ada, chat, id, "two");
    save(id, "typed");
    expect(panel.restore(h.ada, chat, id, 1).versions).toHaveLength(4);
    expect([text(id, 2), text(id, 3), text(id)]).toEqual(["two", "typed", "one"]);
  });
});

describe("versions", () => {
  it("keeps the first and the newest 199, rows and files", () => {
    const { id } = panel.create(h.ada, chat, input("1"));
    for (let number = 2; number <= 205; number++) panel.update(h.ada, chat, id, String(number));
    const left = [1, ...Array.from({ length: 199 }, (_, index) => index + 7)];
    expect(panel.get(h.ada, chat, id).versions.map(({ number }) => number)).toEqual(left);
    expect(files(id)).toEqual(left);
    expect([text(id, 1), text(id, 7), text(id)]).toEqual(["1", "7", "205"]);
    expect(() => text(id, 6)).toThrow(expect.objectContaining({ code: "not-found" }));
  });
  it("stores line ends in one way, and says hash and size of what is stored", () => {
    const item = panel.create(h.ada, chat, input("é\r\nb\rc"));
    expect(readFileSync(join(folder(item.id), "1"), "utf8")).toBe("é\nb\nc");
    expect(item).toMatchObject({ bytes: 6, outside: false, dataOpen: false, versions: [{ number: 1, hash: sha256("é\nb\nc") }] });
  });
  it("makes nothing at all of what is too large", () => {
    expect(() => panel.create(h.ada, chat, input("x".repeat(largestItem + 1)))).toThrow("at most 2 MB");
    expect(panel.list(h.ada, chat)).toEqual([]);
    const { id } = panel.create(h.ada, chat, input("one"));
    expect(() => panel.update(h.ada, chat, id, "x".repeat(largestItem + 1), "New title")).toThrow("at most 2 MB");
    expect(panel.get(h.ada, chat, id)).toMatchObject({ title: "Plan", versions: [{ number: 1 }] });
  });
});

describe("marks for text from elsewhere", () => {
  it("are set by what the model writes and not by what the person writes, and stay", () => {
    outside.add(chat);
    web.add(chat);
    const byHand = panel.create(h.ada, chat, input("mine"), "user");
    expect(row(byHand.id)).toEqual({ outside: 0, copied: 0, web_text: 0, data_open: 0 });
    save(byHand.id, "still mine");
    panel.restore(h.ada, chat, byHand.id, 1);
    expect(row(byHand.id)).toMatchObject({ outside: 0, web_text: 0 });
    panel.update(h.ada, chat, byHand.id, "the model's");
    expect(row(byHand.id)).toMatchObject({ outside: 1, web_text: 1 });
    expect(panel.create(h.ada, chat, input("the model's"))).toMatchObject({ outside: true });
    // As on another branch, where none of that text stands.
    outside.delete(chat);
    web.delete(chat);
    panel.update(h.ada, chat, byHand.id, "again");
    save(byHand.id, "mine again");
    panel.change(h.ada, chat, byHand.id, { title: "Other" });
    expect(row(byHand.id)).toMatchObject({ outside: 1, web_text: 1 });
    expect(panel.hasWebText(h.ada, chat, byHand.id)).toBe(true);
  });
  it("can be given with the text", () => {
    const { id } = panel.create(h.ada, chat, input("a"), "user", { outside: true, webText: true });
    expect(row(id)).toMatchObject({ outside: 1, copied: 0, web_text: 1 });
  });
  it("go along with a copy, which takes the newest version and no entries, and count for nothing in between", () => {
    const from = h.create().id;
    const plain = panel.create(h.ada, from, input("plain"));
    web.add(from);
    outside.add(from);
    const marked = panel.create(h.ada, from, { type: "html", title: "Page", content: "first", language: "" });
    panel.update(h.ada, from, marked.id, "second");
    panel.change(h.ada, from, marked.id, { dataOpen: true });
    h.ada.db.run("INSERT INTO panel_data (item_id, body, revision, updated_at) VALUES (?, '[[\"a\",\"b\"]]', 1, '')", marked.id);
    // What the other chat holds says nothing of an item that was made without it.
    outside.add(chat);
    web.add(chat);
    const copies = [plain, marked].map(({ id }) => panel.copy(h.ada, { conversationId: from, id }, chat));
    expect(copies.map(({ id }) => row(id))).toEqual([{ outside: 0, copied: 1, web_text: 0, data_open: 0 }, { outside: 1, copied: 1, web_text: 1, data_open: 0 }]);
    expect(copies[1]).toMatchObject({ conversationId: chat, type: "html", title: "Page", versions: [{ number: 1, by: "model" }] });
    expect(text(copies[1]?.id as string)).toBe("second");
    expect(h.ada.db.all("SELECT item_id FROM panel_data")).toEqual([{ item_id: marked.id }]);
    const again = panel.copy(h.ada, { conversationId: chat, id: copies[1]?.id as string }, h.create().id);
    expect(row(again.id)).toMatchObject({ outside: 1, copied: 1, web_text: 1 });
  });
  it("are set when nobody has said how to find out", () => {
    const { id } = new Panel().create(h.ada, chat, input("a"));
    expect(row(id)).toMatchObject({ outside: 1, web_text: 1 });
  });
});

describe("changing and removing", () => {
  it("changes what is given, and tells who listens of every change", () => {
    const heard: string[] = [];
    panel.onChange.push((_space, conversationId, id) => {
      let title = "gone";
      try { title = panel.get(h.ada, conversationId, id).title; } catch { /* It was removed. */ }
      heard.push(title);
    });
    const { id } = panel.create(h.ada, chat, { ...input("a"), type: "code" });
    expect(panel.change(h.ada, chat, id, { title: "New", language: "python", dataOpen: true })).toMatchObject({ title: "New", language: "python", dataOpen: true });
    expect(panel.change(h.ada, chat, id, { dataOpen: false })).toMatchObject({ title: "New", language: "python", dataOpen: false });
    save(id, "b");
    save(id, "b");
    panel.remove(h.ada, chat, id);
    expect(heard).toEqual(["Plan", "New", "New", "New", "gone"]);
    expect(existsSync(folder(id))).toBe(false);
    expect(h.ada.db.get("SELECT 1 AS one FROM panel_versions WHERE item_id = ?", id)).toBeUndefined();
  });
  it("finds an item only in its own conversation", () => {
    const { id } = panel.create(h.ada, chat, input("a"));
    const other = h.create().id;
    for (const attempt of [
      () => panel.save(h.ada, other, id, newest(id), { content: "x" }), () => panel.change(h.ada, other, id, { title: "x" }), () => panel.remove(h.ada, other, id),
      () => panel.markSeen(h.ada, other, id, 1), () => panel.copy(h.ada, { conversationId: other, id }, other), () => panel.hasWebText(h.ada, other, id), () => panel.restore(h.ada, other, id, 1),
      () => panel.copy(h.ada, { conversationId: chat, id }, "nowhere"), () => panel.save(h.spaces.get("bob"), chat, id, newest(id), { content: "x" }),
    ]) expect(attempt).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(panel.get(h.ada, chat, id)).toMatchObject({ title: "Plan", versions: [{ number: 1 }] });
  });
  it("leaves the old text when the new one cannot be put in its place", () => {
    const { id } = panel.create(h.ada, chat, input("a"));
    save(id, "typed");
    const before = panel.get(h.ada, chat, id);
    const spy = vi.spyOn(h.ada.db, "run").mockImplementation(() => { throw new Error("away"); });
    try { expect(() => save(id, "lost")).toThrow("away"); } finally { spy.mockRestore(); }
    expect(panel.get(h.ada, chat, id)).toEqual(before);
    expect([text(id), files(id)]).toEqual(["typed", [1, 2]]);
  });
});
