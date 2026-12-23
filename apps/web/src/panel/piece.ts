import type { TextChange } from "@newharness/documents";

/** A piece of a text that is edited by itself. */
export type Piece = { from: number; to: number };

/**
 * What changes of the whole text do to a piece of it: where it is then, and the changes within it. What is written directly before or behind it is
 * not part of it. A change that reaches over its edge takes away what it covers, and its new text stands outside.
 */
export function inPiece({ from, to }: Piece, changes: TextChange[]): { piece: Piece; changes: TextChange[] } {
  const within: TextChange[] = [];
  let ahead = 0;
  let grown = 0;
  for (const [start, end, insert] of changes) {
    const change = insert.length - (end - start);
    if (end <= from) ahead += change;
    else if (start < to) {
      const isInside = start >= from && end <= to;
      const [cutFrom, cutTo] = [Math.max(start, from), Math.min(end, to)];
      const added = isInside ? insert : "";
      within.push([cutFrom - from, cutTo - from, added]);
      grown += added.length - (cutTo - cutFrom);
      if (start < from) ahead += insert.length - (from - start);
    }
  }
  return { piece: { from: from + ahead, to: to + ahead + grown }, changes: within };
}
