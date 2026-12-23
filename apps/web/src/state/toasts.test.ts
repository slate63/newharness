import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dismissTagged, showToast, toasts } from "./toasts.ts";

let visible: boolean;
let document: EventTarget;
const texts = () => toasts.get().list.map((toast) => toast.text);
beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  document = Object.defineProperty(new EventTarget(), "visibilityState", { get: () => (visible ? "visible" : "hidden") });
  vi.stubGlobal("document", document);
});
afterEach(() => { toasts.set({ list: [] }); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("takes news away after six seconds and leaves errors", () => {
  showToast("info", "Saved");
  showToast("error", "It failed");
  vi.advanceTimersByTime(5999);
  expect(texts()).toEqual(["Saved", "It failed"]);
  vi.advanceTimersByTime(1);
  expect(texts()).toEqual(["It failed"]);
});
it("leaves news that can be undone for as long as it says", () => {
  showToast("info", "Deleted a.ts.", { label: "Undo", run: () => {} }, undefined, 10);
  vi.advanceTimersByTime(9999);
  expect(texts()).toEqual(["Deleted a.ts."]);
  vi.advanceTimersByTime(1);
  expect(texts()).toEqual([]);
});
it("keeps what arrived on a hidden page until six seconds after the page is seen", () => {
  visible = false;
  showToast("info", "Kitchen: The reply is ready.");
  vi.advanceTimersByTime(3_600_000);
  expect(texts()).toHaveLength(1);
  visible = true;
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(5999);
  expect(texts()).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(texts()).toEqual([]);
});
it("shows only the newest of a conversation, and takes it back alone", () => {
  showToast("info", "Kitchen: It has a question for you.", undefined, "kitchen");
  showToast("info", "Garden: The reply is ready.", undefined, "garden");
  showToast("info", "Kitchen: The reply is ready.", undefined, "kitchen");
  expect(texts()).toEqual(["Garden: The reply is ready.", "Kitchen: The reply is ready."]);
  dismissTagged("kitchen");
  expect(texts()).toEqual(["Garden: The reply is ready."]);
});
