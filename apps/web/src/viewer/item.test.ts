import { describe, expect, it } from "vitest";
import { codeLines, readItem, whereTo } from "./item.ts";

describe("the item given to the frame", () => {
  it("is read when it is complete, with safe values for what is missing", () => {
    expect(readItem('{"type":"code","title":"a","language":"ts","content":"x","theme":"dark"}')).toEqual({ type: "code", title: "a", language: "ts", content: "x", dark: true, mode: "show" });
    expect(readItem('{"type":"svg","content":""}')).toEqual({ type: "svg", title: "", language: "", content: "", dark: false, mode: "show" });
  });
  it("is refused when it is something else", () => {
    for (const json of ["", "null", "[]", '{"type":"html","content":"x"}', '{"type":"code","content":3}']) expect(readItem(json)).toBeNull();
  });
  it("is a sheet or slides, and only slides are presented", () => {
    const read = (type: string, mode?: string) => { const item = readItem(JSON.stringify({ type, content: "x", mode })); return [item?.type, item?.mode]; };
    expect(read("sheet")).toEqual(["sheet", "show"]);
    expect(read("slides", "present")).toEqual(["slides", "present"]);
    expect(read("slides", "print")).toEqual(["slides", "print"]);
    expect(read("markdown", "present")).toEqual(["markdown", "show"]);
    expect(read("slides", "anything")).toEqual(["slides", "show"]);
  });
  it("is a page only where it is printed", () => {
    const read = (mode?: string) => readItem(JSON.stringify({ type: "html", content: "x", mode }))?.mode;
    expect([read("print"), read("show"), read("present"), read()]).toEqual(["print", undefined, undefined, undefined]);
  });
  it("is split into lines", () => {
    expect(codeLines("a\r\n\n b\n")).toEqual(["a", "", " b"]);
    expect(codeLines("")).toEqual([""]);
  });
});

describe("the keys of a presentation", () => {
  it("go one on or back and to the ends, and never past them", () => {
    expect(["ArrowRight", " ", "PageDown", "ArrowLeft", "PageUp", "Home", "End"].map((key) => whereTo(key, 1, 4))).toEqual([2, 2, 2, 0, 0, 0, 3]);
    expect([whereTo("ArrowRight", 3, 4), whereTo("ArrowLeft", 0, 4), whereTo("End", 0, 0)]).toEqual([3, 0, 0]);
  });
  it("leave every other key alone", () => {
    for (const key of ["n", "Tab", "ArrowDown", "Escape", "toString"]) expect(whereTo(key, 1, 4)).toBeNull();
  });
});
