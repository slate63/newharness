import type { PanelItem } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { afterChange, type PanelState } from "./after-change.ts";
import { readFrameMessage } from "./frame-message.ts";
import { clampPanel, resizeByKey } from "./size.ts";

const item = (id: string, count: number, by: "model" | "user" = "model"): PanelItem => ({
  id, conversationId: "c", type: "code", title: id, language: "", updatedAt: "", versions: Array.from({ length: count }, (_unused, index) => ({ number: index + 1, at: "", by })),
});
const state = (change: Partial<PanelState> = {}): PanelState => ({ conversationId: "c", items: [item("a", 2)], shown: null, version: null, ...change });

describe("messages from the frame", () => {
  it("accepts only the two known shapes", () => {
    expect(readFrameMessage({ type: "ready", extra: 1 })).toEqual({ type: "ready" });
    expect(readFrameMessage({ type: "problem", message: "x".repeat(900) })).toMatchObject({ message: "x".repeat(500) });
    for (const data of [null, "ready", { type: "problem" }, { type: "problem", message: 3 }, { type: "navigate" }]) expect(readFrameMessage(data)).toBeNull();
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
  it("ignores other conversations", () => {
    const before = state();
    expect(afterChange(before, { ...item("b", 1), conversationId: "other" }, true)).toBe(before);
  });
});
