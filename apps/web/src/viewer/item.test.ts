import { describe, expect, it } from "vitest";
import { codeLines, readItem } from "./item.ts";

describe("the item given to the frame", () => {
  it("is read when it is complete, with safe values for what is missing", () => {
    expect(readItem('{"type":"code","title":"a","language":"ts","content":"x","theme":"dark"}')).toEqual({ type: "code", title: "a", language: "ts", content: "x", dark: true });
    expect(readItem('{"type":"svg","content":""}')).toEqual({ type: "svg", title: "", language: "", content: "", dark: false });
  });
  it("is refused when it is something else", () => {
    for (const json of ["", "null", "[]", '{"type":"html","content":"x"}', '{"type":"code","content":3}']) expect(readItem(json)).toBeNull();
  });
  it("is split into lines", () => {
    expect(codeLines("a\r\n\n b\n")).toEqual(["a", "", " b"]);
    expect(codeLines("")).toEqual([""]);
  });
});
