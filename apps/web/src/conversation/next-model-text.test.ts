import { describe, expect, it } from "vitest";
import { type NextNames, nextModelText } from "./next-model-text.ts";

const model = { connectionId: "c", model: "qwen3-8b" };
const next = { model, used: 18_043, window: 8192, assumed: false, summary: "none" as const, pictures: 0 };
const names: NextNames = { now: "gemma", next: "qwen3-8b", machine: null };

describe("what is said before another model takes over", () => {
  it("names the machine only when the chat goes to another one", () => {
    expect(nextModelText(next, names)).toEqual([expect.stringMatching(/^From your next message, qwen3-8b answers\. It reads the chat again, about 18.000 tokens\.$/)]);
    expect(nextModelText({ ...next, used: 640 }, { ...names, machine: "study-pc" })).toEqual(["From your next message, qwen3-8b on study-pc answers. It reads the chat again, about 640 tokens."]);
  });

  it("counts the pictures it is not shown", () => {
    const said = (pictures: number) => nextModelText({ ...next, pictures }, names).slice(1);
    expect(said(0)).toEqual([]);
    expect(said(1)).toEqual(["1 picture is not shown to it, because it cannot see."]);
    expect(said(3)).toEqual(["3 pictures are not shown to it, because it cannot see."]);
  });

  it("says who writes a summary, or that there will be none", () => {
    const said = (summary: "old" | "new" | "blocked") => nextModelText({ ...next, summary }, names).slice(1);
    expect(said("old")).toEqual(["gemma first writes a summary, because the chat is longer than qwen3-8b can take."]);
    expect(said("new")).toEqual(["gemma cannot be reached, so qwen3-8b summarises the part that fits."]);
    expect(said("blocked")).toEqual(["This chat is longer than qwen3-8b can take, and auto-compact is off. Compact it, or choose another model."]);
  });

  it("says when the window of the chosen model is only assumed", () => {
    expect(nextModelText({ ...next, assumed: true }, names).slice(1)).toEqual(["How much qwen3-8b takes is not known yet."]);
  });
});
