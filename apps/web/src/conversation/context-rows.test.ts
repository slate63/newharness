import { describe, expect, it } from "vitest";
import { contextRows } from "./context-rows.ts";

const use = {
  window: 1000, used: 500, trimAt: 600, compactAt: 800, automatic: true, compacting: false, due: false, assumed: false,
  parts: [{ name: "Base instructions", tokens: 40 }, { name: "Memories", tokens: 10 }, { name: "Skill catalogue", tokens: 30 }, { name: "Tool definitions", tokens: 60 }, { name: "Empty", tokens: 0 }, { name: "Conversation", tokens: 360 }],
};

describe("the rows of the context panel", () => {
  it("start with the coloured kinds and end with the smallest, and leave out what is empty", () => {
    expect(contextRows(use).filled.map((row) => [row.name, row.kind])).toEqual([["Conversation", "messages"], ["Tool definitions", "tools"], ["Base instructions", "prompt"], ["Skill catalogue", "other"], ["Memories", "other"]]);
    expect(contextRows(use).filled[0]?.share).toBe(0.36);
  });
  it("divide what is left at the chosen level, and always add up to the window", () => {
    expect(contextRows(use).left).toEqual({ buffer: 200, free: 300 });
    expect(contextRows({ ...use, used: 900 }).left).toEqual({ buffer: 100, free: 0 });
    expect(contextRows({ ...use, used: 1100 }).left).toEqual({ buffer: 0, free: 0 });
    expect(contextRows({ ...use, automatic: false }).left).toEqual({ buffer: 0, free: 500 });
  });
  it("say nothing about room when the size of the window is a guess", () => { expect(contextRows({ ...use, assumed: true }).left).toBeNull(); });
});
