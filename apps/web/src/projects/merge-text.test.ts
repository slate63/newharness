import { describe, expect, it } from "vitest";
import { followSaved } from "./merge-text.ts";

describe("notes that change while they are edited", () => {
  it("follows the saved text while nothing was typed", () => {
    expect(followSaved("a", "a", "a\n- b\n")).toEqual({ base: "a\n- b\n", text: "a\n- b\n", outcome: "same" });
    expect(followSaved("a", "mine", "a")).toEqual({ base: "a", text: "mine", outcome: "same" });
  });
  it("adds what was appended to what the user wrote", () => {
    expect(followSaved("a\n", "a changed\n", "a\n- b\n")).toEqual({ base: "a\n- b\n", text: "a changed\n- b\n", outcome: "merged" });
    expect(followSaved("", "mine", "- b\n").text).toBe("mine\n- b\n");
  });
  it("keeps the user's text and says so when the two disagree", () => {
    expect(followSaved("a", "mine", "other")).toEqual({ base: "other", text: "mine", outcome: "conflict" });
  });
});
