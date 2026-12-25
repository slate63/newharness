import { expect, it } from "vitest";
import { coreMethods } from "./methods.ts";

it("sets a goal from words, or clears it with null", () => {
  const { params } = coreMethods["conversations.setGoal"];
  expect(params.parse({ id: "c1", goal: null })).toEqual({ id: "c1", goal: null });
  expect(params.parse({ id: "c1", goal: " the tests pass " })).toEqual({ id: "c1", goal: "the tests pass" });
  expect(params.safeParse({ id: "c1", goal: "  " }).success).toBe(false);
  expect(params.safeParse({ id: "c1", goal: "x".repeat(2001) }).success).toBe(false);
  expect(params.safeParse({ id: "c1" }).success).toBe(false);
});
// tried
