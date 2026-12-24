import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GitState } from "./git-work.ts";
import { GitStates } from "./states.ts";

const on = (branch: string): GitState => ({ branch, changed: 0, ahead: 0, behind: 0, partial: false });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const soon = () => vi.advanceTimersByTimeAsync(1);

it("shows what is known, looks once, and tells when it is something else", async () => {
  const states = new GitStates();
  const look = vi.fn(async () => on("main")), differs = vi.fn();
  expect(states.shown("a", look, differs)).toBeNull();
  expect(states.shown("a", look, differs)).toBeNull();
  expect(look).not.toHaveBeenCalled();
  await soon();
  expect(look).toHaveBeenCalledTimes(1); expect(differs).toHaveBeenCalledTimes(1);
  expect(states.shown("a", look, differs)).toEqual(on("main"));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(look).toHaveBeenCalledTimes(1);
  states.shown("a", look, differs);
  await soon();
  expect(look).toHaveBeenCalledTimes(2); expect(differs).toHaveBeenCalledTimes(1);
});
it("looks again after a change, but at most every ten seconds", async () => {
  const states = new GitStates();
  let branch = "main";
  const look = vi.fn(async () => on(branch)), differs = vi.fn();
  states.shown("a", look, differs); await soon();
  branch = "other"; states.changed("a"); states.shown("a", look, differs);
  await vi.advanceTimersByTimeAsync(9000);
  expect(look).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1100);
  expect(look).toHaveBeenCalledTimes(2); expect(differs).toHaveBeenCalledTimes(2);
  expect(states.shown("a", look, differs)).toEqual(on("other"));
});
it("looks at one workspace after another, and goes on when one cannot be looked at", async () => {
  const states = new GitStates();
  const first = Promise.withResolvers<GitState>(), second = vi.fn(async () => on("b"));
  states.shown("a", () => first.promise, () => {}); states.shown("b", second, () => {});
  await soon();
  expect(second).not.toHaveBeenCalled();
  first.reject(new Error("away"));
  await soon();
  expect(second).toHaveBeenCalledTimes(1);
});
it("looks at once for somebody who waits, and keeps nothing of a workspace that is gone", async () => {
  const states = new GitStates();
  const look = vi.fn(async () => on("main"));
  expect(await states.now("a", look)).toEqual(on("main"));
  expect(await states.now("a", look)).toEqual(on("main"));
  expect(look).toHaveBeenCalledTimes(1);
  states.changed("a");
  await states.now("a", look);
  expect(look).toHaveBeenCalledTimes(2);
  states.forget("a");
  expect(states.shown("a", look, () => {})).toBeNull();
});
