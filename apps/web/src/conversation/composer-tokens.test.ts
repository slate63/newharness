import { describe, expect, it } from "vitest";
import { mentionAt, replaceMention, withoutMention } from "./composer-tokens.ts";

describe("an @ word", () => {
  it("becomes a path", () => {
    expect(replaceMention("fix @ma please", { start: 4, end: 7 }, "src/main.ts")).toBe("fix src/main.ts please");
    expect(replaceMention("@", { start: 0, end: 1 }, "a.md")).toBe("a.md ");
  });
  it("is found at the caret, at the start or after a space", () => {
    expect(mentionAt("@Rea", 4)).toEqual({ query: "rea", start: 0, end: 4 });
    expect(mentionAt("see @ and more", 5)).toEqual({ query: "", start: 4, end: 5 });
    expect(mentionAt("mail a@b.example", 16)).toBeNull();
    expect(mentionAt("@done now", 9)).toBeNull();
  });
  it("is taken out cleanly", () => {
    expect(withoutMention("see @read and more", { start: 4, end: 9 })).toBe("see and more");
    expect(withoutMention("@read", { start: 0, end: 5 })).toBe("");
  });
});
