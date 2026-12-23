import type { Column } from "@newharness/documents";

/** A place on the screen, counted from 0. Row -1 holds the names of the columns. */
export type Place = { row: number; column: number };
export type GridKey = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing">;
export type GridStep =
  | { do: "go" | "save"; to: Place }
  /** Closes the cell and leaves it as it was. */
  | { do: "leave" }
  | { do: "edit" }
  /** Opens the cell empty. The key itself then goes into it, so that accents and other ways of writing work as everywhere. */
  | { do: "type" }
  | { do: "clear" }
  | { do: "undo" };

/** What a key does in the grid. Null leaves it to the browser. */
export function stepFor(key: GridKey, at: Place, { rows, columns, page }: { rows: number; columns: number; page: number }, { isEditing, kind, isReadOnly }: { isEditing: boolean; kind: Column["kind"]; isReadOnly: boolean }): GridStep | null {
  const { shiftKey } = key;
  const hasCommand = (key.ctrlKey || key.metaKey) && !key.altKey;
  const to = (down: number, right: number): Place => ({ row: Math.max(-1, Math.min(at.row + down, rows - 1)), column: Math.max(0, Math.min(at.column + right, columns - 1)) });
  if (isEditing) {
    if (key.isComposing || hasCommand) return null;
    if (key.key === "Escape") return { do: "leave" };
    if (key.key === "Enter" && !shiftKey) return { do: "save", to: to(1, 0) };
    return key.key === "Tab" ? { do: "save", to: to(0, shiftKey ? -1 : 1) } : null;
  }

  if (key.altKey && !key.ctrlKey && key.key.length > 1 && key.key !== "Dead") return null;
  const first = Math.min(0, rows - 1);
  switch (key.key) {
    case "ArrowDown": return { do: "go", to: to(1, 0) };
    case "ArrowUp": return { do: "go", to: to(-1, 0) };
    case "ArrowLeft": return { do: "go", to: to(0, -1) };
    case "ArrowRight": return { do: "go", to: to(0, 1) };
    case "PageDown": return { do: "go", to: to(page, 0) };
    case "PageUp": return { do: "go", to: { ...at, row: Math.max(first, at.row - page) } };
    case "Home": return { do: "go", to: { row: hasCommand ? first : at.row, column: 0 } };
    case "End": return { do: "go", to: { row: hasCommand ? rows - 1 : at.row, column: columns - 1 } };
    // At the end of a row Tab goes on to what comes after the grid. Otherwise nobody could leave it with the keyboard.
    case "Tab": return at.column === (shiftKey ? 0 : columns - 1) ? null : { do: "go", to: to(0, shiftKey ? -1 : 1) };
  }

  if (isReadOnly) return null;
  if (hasCommand && key.key.toLowerCase() === "z" && !shiftKey) return { do: "undo" };
  if (at.row < 0) return null;
  const isTick = kind === "yes/no";
  if (key.key === "Enter" && !hasCommand) return isTick ? { do: "go", to: to(1, 0) } : { do: "edit" };
  if (key.key === "F2") return { do: "edit" };
  if (key.key === "Delete" || key.key === "Backspace") return { do: "clear" };
  if (hasCommand) return key.key.toLowerCase() === "v" && !isTick ? { do: "type" } : null;
  const isTyped = key.key.length === 1 || key.key === "Dead" || key.key === "Process";
  return isTyped && (!isTick || key.key === "=") ? { do: "type" } : null;
}
