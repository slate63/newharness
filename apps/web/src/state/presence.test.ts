import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportPresence, watchPresence } from "./presence.ts";
import { route } from "./route.ts";
import { client } from "./session.ts";

/** A page in a made-up browser: on screen, with the focus. */
let page: { visible: boolean; focus: boolean };
let window: EventTarget;
let document: EventTarget;
let stop: () => void;
const reports = vi.fn<(looking: boolean, conversationId: string | null) => void>();
const press = () => window.dispatchEvent(new Event("keydown"));
const turnAway = () => { page.focus = false; window.dispatchEvent(new Event("blur")); };
const comeBack = () => { page.focus = true; window.dispatchEvent(new Event("focus")); };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00Z") });
  page = { visible: true, focus: true };
  window = new EventTarget();
  document = Object.defineProperties(new EventTarget(), { visibilityState: { get: () => (page.visible ? "visible" : "hidden") }, hasFocus: { value: () => page.focus } });
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  reports.mockClear();
  vi.spyOn(client, "request").mockImplementation((async (method: string, params: { looking: boolean; conversationId: string | null }) => {
    if (method === "presence.set") reports(params.looking, params.conversationId);
    return {};
  }) as never);
  route.set({ screen: "conversation", id: "kitchen" });
  stop = watchPresence();
  reportPresence();
  vi.advanceTimersByTime(200);
});
afterEach(() => {
  stop();
  route.set({ screen: "new" });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("says after a connection that the page is in use and what it shows", () => {
  expect(reports.mock.calls).toEqual([[true, "kitchen"]]);
  reportPresence();
  expect(reports.mock.calls).toEqual([[true, "kitchen"], [true, "kitchen"]]);
});
it("says that nobody uses the page three minutes after the last key, once", () => {
  vi.advanceTimersByTime(60_000);
  press();
  vi.advanceTimersByTime(179_000);
  expect(reports).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1500);
  expect(reports.mock.calls.slice(1)).toEqual([[false, "kitchen"]]);
  vi.advanceTimersByTime(600_000);
  expect(reports).toHaveBeenCalledTimes(2);
  press();
  vi.advanceTimersByTime(150);
  expect(reports.mock.calls.slice(2)).toEqual([[true, "kitchen"]]);
});
it.each(["pointermove", "pointerdown", "wheel", "touchstart"])("counts %s as use", (kind) => {
  vi.advanceTimersByTime(100_000);
  window.dispatchEvent(new Event(kind));
  vi.advanceTimersByTime(100_000);
  expect(reports).toHaveBeenCalledTimes(1);
});
it("says so 150 ms after the page loses the focus, and not before", () => {
  turnAway();
  vi.advanceTimersByTime(149);
  expect(reports).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(reports.mock.calls.slice(1)).toEqual([[false, "kitchen"]]);
});
it("says nothing when the focus is back at once", () => {
  turnAway();
  vi.advanceTimersByTime(100);
  comeBack();
  vi.advanceTimersByTime(1000);
  expect(reports).toHaveBeenCalledTimes(1);
});
it("counts coming back to the page as use, however long it was left", () => {
  turnAway();
  vi.advanceTimersByTime(3_600_000);
  comeBack();
  vi.advanceTimersByTime(150);
  expect(reports.mock.calls.slice(1)).toEqual([[false, "kitchen"], [true, "kitchen"]]);
});
it("says so when the page is hidden, and names no conversation on another screen", () => {
  page.visible = false;
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(150);
  route.set({ screen: "settings", section: "general" });
  vi.advanceTimersByTime(150);
  expect(reports.mock.calls.slice(1)).toEqual([[false, "kitchen"], [false, null]]);
});
it("tries again at the next change when the server did not take it", async () => {
  vi.mocked(client.request).mockRejectedValueOnce(new Error("disconnected"));
  turnAway();
  await vi.advanceTimersByTimeAsync(150);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(150);
  expect(reports.mock.calls.slice(1)).toEqual([[false, "kitchen"]]);
});
