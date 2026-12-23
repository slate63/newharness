import type { PanelItem } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { afterChange, type PanelState, withoutItem } from "./after-change.ts";
import { readFrameMessage } from "./frame-message.ts";
import { clampPanel, resizeByKey } from "./size.ts";

const item = (id: string, count: number, by: "model" | "user" = "model"): PanelItem => ({
  id, conversationId: "c", type: "code", title: id, language: "", updatedAt: "", outside: false, dataOpen: false, bytes: 0, versions: Array.from({ length: count }, (_unused, index) => ({ number: index + 1, at: "", by, hash: String(index + 1) })),
});
const state = (change: Partial<PanelState> = {}): PanelState => ({ conversationId: "c", items: [item("a", 2)], shown: null, version: null, ...change });

describe("messages from the frame", () => {
  it("accepts only the known shapes", () => {
    expect(readFrameMessage({ type: "ready", extra: 1 })).toEqual({ type: "ready" });
    expect(readFrameMessage({ type: "problem", message: "x".repeat(900) })).toMatchObject({ message: "x".repeat(500) });
    for (const data of [null, "ready", { type: "problem" }, { type: "problem", message: 3 }, { type: "navigate" }]) expect(readFrameMessage(data)).toBeNull();
  });
  it("takes a place in the item only when it is a whole number", () => {
    expect(readFrameMessage({ type: "scroll", at: 120 })).toEqual({ type: "scroll", at: 120 });
    for (const at of [-1, 1.5, Infinity, NaN, "120", null, undefined, {}]) expect(readFrameMessage({ type: "scroll", at })).toBeNull();
  });
  it("takes a link only when it leads to a web page and is not endless", () => {
    expect(readFrameMessage({ type: "link", address: "https://example.org/a?b=1#c", extra: 1 })).toEqual({ type: "link", address: "https://example.org/a?b=1#c" });
    expect(readFrameMessage({ type: "link", address: "http://example.org" })).toEqual({ type: "link", address: "http://example.org/" });
    const start = "https://example.org/", longest = start.padEnd(2000, "x");
    expect(readFrameMessage({ type: "link", address: longest })).toEqual({ type: "link", address: longest });
    for (const address of [
      `${longest}x`, "javascript:alert(1)", " javascript:alert(1)", "data:text/html,x", "blob:https://example.org/1", "file:///etc/passwd", "mailto:x@example.org", "/api/session", "//example.org", "", 3, null, undefined, [start], { href: start },
    ]) expect(readFrameMessage({ type: "link", address }), String(address).slice(0, 40)).toBeNull();
    expect(readFrameMessage({ type: "link" })).toBeNull();
  });
  it("takes a marked passage only as two whole numbers in their order", () => {
    expect(readFrameMessage({ type: "marked", from: 8, to: 33, extra: 1 })).toEqual({ type: "marked", from: 8, to: 33 });
    // Nothing is marked any more.
    expect(readFrameMessage({ type: "marked", from: 0, to: 0 })).toEqual({ type: "marked", from: 0, to: 0 });
    for (const [from, to] of [["x", 3], [undefined, 3], [0, undefined], [-1, 3], [5, 3], [0.5, 3], [0, Infinity], [NaN, NaN], ["0", "3"], [null, 3], [[0], [3]]]) expect(readFrameMessage({ type: "marked", from, to })).toBeNull();
    expect(readFrameMessage({ type: "marked", from: "x" })).toBeNull();
  });
  it("takes a part that was pointed at only as a text of at most 4,000 characters", () => {
    expect(readFrameMessage({ type: "pointed", part: "<h1>Tea</h1>", extra: 1 })).toEqual({ type: "pointed", part: "<h1>Tea</h1>" });
    // Escape: nothing was chosen.
    expect(readFrameMessage({ type: "pointed", part: "" })).toEqual({ type: "pointed", part: "" });
    expect(readFrameMessage({ type: "pointed", part: "x".repeat(4000) })).toMatchObject({ type: "pointed" });
    for (const part of ["x".repeat(4001), 3, null, undefined, ["a"], { length: 1 }, "\ud800"]) expect(readFrameMessage({ type: "pointed", part })).toBeNull();
  });
});

describe("the divider", () => {
  it("keeps both sides usable", () => {
    expect(clampPanel(10, 1000)).toBe(280);
    expect(clampPanel(2000, 1000)).toBe(640);
    expect(clampPanel(400, 500)).toBe(280);
  });
  it("moves by keyboard and ignores other keys", () => {
    expect(resizeByKey("ArrowLeft", 400, 1000)).toBe(432);
    expect(resizeByKey("End", 400, 1000)).toBe(280);
    expect(resizeByKey("a", 400, 1000)).toBeNull();
  });
});

describe("when an item changes", () => {
  it("opens a new item, and only a new one", () => {
    expect(afterChange(state(), item("b", 1), true)).toMatchObject({ shown: "b", version: null });
    expect(afterChange(state(), item("b", 1), false)).toMatchObject({ shown: null });
    expect(afterChange(state(), item("a", 3), true)).toMatchObject({ shown: null });
    expect(afterChange(state({ shown: "a" }), item("b", 1), true)).toMatchObject({ shown: "b" });
  });
  it("moves a visible item to its new version and leaves the others", () => {
    expect(afterChange(state({ shown: "a", version: 1 }), item("a", 3), true)).toMatchObject({ shown: "a", version: null });
    expect(afterChange(state({ shown: "a", version: 1 }), item("a", 2), true)).toMatchObject({ version: 1 });
  });
  it("moves on also when an old version went as the new one came", () => {
    const full = item("a", 3);
    const next = { ...full, versions: item("a", 4).versions.toSpliced(1, 1) };
    expect(afterChange(state({ items: [full], shown: "a", version: 1 }), next, true)).toMatchObject({ version: null });
  });
  it("takes a deleted item away and leaves it chosen, so that the panel can say so", () => {
    expect(withoutItem(state({ shown: "a" }), "c", "a")).toMatchObject({ items: [], shown: "a" });
    const before = state();
    expect(withoutItem(before, "other", "a")).toBe(before);
  });
  it("ignores other conversations", () => {
    const before = state();
    expect(afterChange(before, { ...item("b", 1), conversationId: "other" }, true)).toBe(before);
  });
});
