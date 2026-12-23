import { describe, expect, it } from "vitest";
import { type GridKey, stepFor } from "./grid-keys.ts";

const size = { rows: 100, columns: 4, page: 10 };
const at = { row: 5, column: 1 };
const press = (key: string, more: Partial<GridKey> = {}): GridKey => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...more });
const moving = (key: GridKey, from = at, kind: "text" | "yes/no" = "text", isReadOnly = false) => stepFor(key, from, size, { isEditing: false, kind, isReadOnly });
const writing = (key: GridKey, from = at) => stepFor(key, from, size, { isEditing: true, kind: "text", isReadOnly: false });

describe("a cell that is being written in", () => {
  it("is saved by Enter, which goes down, and by Tab, which goes right", () => {
    expect(writing(press("Enter"))).toEqual({ do: "save", to: { row: 6, column: 1 } });
    expect(writing(press("Tab"))).toEqual({ do: "save", to: { row: 5, column: 2 } });
    expect(writing(press("Tab", { shiftKey: true }))).toEqual({ do: "save", to: { row: 5, column: 0 } });
  });
  it("is left as it was by Escape", () => expect(writing(press("Escape"))).toEqual({ do: "leave" }));
  it("is saved at the edge too, where there is nowhere to go", () => {
    expect(writing(press("Enter"), { row: 99, column: 1 })).toEqual({ do: "save", to: { row: 99, column: 1 } });
    expect(writing(press("Tab"), { row: 5, column: 3 })).toEqual({ do: "save", to: { row: 5, column: 3 } });
    expect(writing(press("Tab", { shiftKey: true }), { row: 5, column: 0 })).toEqual({ do: "save", to: { row: 5, column: 0 } });
  });
  it("keeps every other key, a new line with Shift, and an Enter that ends a composed word", () => {
    for (const key of [press("ArrowDown"), press("a"), press("Delete"), press("z", { ctrlKey: true }), press("Enter", { shiftKey: true }), press("Enter", { isComposing: true }), press("Escape", { isComposing: true })]) expect(writing(key)).toBeNull();
  });
});

describe("moving about in the grid", () => {
  it.each([
    ["ArrowDown", {}, 6, 1], ["ArrowUp", {}, 4, 1], ["ArrowLeft", {}, 5, 0], ["ArrowRight", {}, 5, 2], ["Tab", {}, 5, 2], ["Tab", { shiftKey: true }, 5, 0],
    ["PageDown", {}, 15, 1], ["PageUp", {}, 0, 1], ["Home", {}, 5, 0], ["End", {}, 5, 3], ["Home", { ctrlKey: true }, 0, 0], ["End", { metaKey: true }, 99, 3],
  ])("%s %o", (key, more, row, column) => expect(moving(press(key, more))).toEqual({ do: "go", to: { row, column } }));

  it("reaches the names of the columns above the first row, and stops at the edges", () => {
    expect(moving(press("ArrowUp"), { row: 0, column: 1 })).toEqual({ do: "go", to: { row: -1, column: 1 } });
    expect(moving(press("ArrowUp"), { row: -1, column: 1 })).toEqual({ do: "go", to: { row: -1, column: 1 } });
    expect(moving(press("ArrowDown"), { row: 99, column: 1 })).toEqual({ do: "go", to: { row: 99, column: 1 } });
  });
  it("lets Tab leave the grid at the end of a row", () => {
    expect(moving(press("Tab"), { row: 5, column: 3 })).toBeNull();
    expect(moving(press("Tab", { shiftKey: true }), { row: 5, column: 0 })).toBeNull();
  });
  it("leaves the keys of the browser alone", () => {
    for (const key of [press("r", { metaKey: true }), press("c", { ctrlKey: true }), press("ArrowLeft", { altKey: true }), press("F5"), press("Shift")]) expect(moving(key)).toBeNull();
  });
});

describe("beginning to write", () => {
  it("opens the cell with what it holds, or empty for what is typed or pasted", () => {
    expect(moving(press("Enter"))).toEqual({ do: "edit" });
    expect(moving(press("F2"))).toEqual({ do: "edit" });
    for (const key of [press("a"), press("="), press(" "), press("Dead"), press("Process"), press("v", { ctrlKey: true }), press("@", { ctrlKey: true, altKey: true })]) expect(moving(key)).toEqual({ do: "type" });
  });
  it("empties a cell, and takes back the last change", () => {
    expect(moving(press("Delete"))).toEqual({ do: "clear" });
    expect(moving(press("Backspace"))).toEqual({ do: "clear" });
    expect(moving(press("z", { metaKey: true }))).toEqual({ do: "undo" });
  });
  it("leaves the space bar to a tick, and goes down from it with Enter", () => {
    expect(moving(press(" "), at, "yes/no")).toBeNull();
    expect(moving(press("x"), at, "yes/no")).toBeNull();
    expect(moving(press("Enter"), at, "yes/no")).toEqual({ do: "go", to: { row: 6, column: 1 } });
    expect(moving(press("="), at, "yes/no")).toEqual({ do: "type" });
  });
  it("changes nothing in the names of columns, nor when the sheet can only be read", () => {
    for (const key of [press("a"), press("Enter"), press(" "), press("Delete"), press("F2")]) {
      expect(moving(key, { row: -1, column: 1 })).toBeNull();
      expect(moving(key, at, "text", true)).toBeNull();
    }
    expect(moving(press("ArrowDown"), at, "text", true)).toEqual({ do: "go", to: { row: 6, column: 1 } });
  });
});
