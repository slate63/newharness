import type { Mark } from "./marks.ts";
import { coloured } from "./pieces.ts";

/** A text cut into its colours, for a part of a page that React does not make. */
export const colouredNodes = (text: string, marks: readonly Mark[]): (string | HTMLElement)[] =>
  coloured(text, marks).map((piece) => {
    if (typeof piece === "string") return piece;
    const span = document.createElement("span");
    span.className = `code-${piece.kind}`;
    span.textContent = piece.text;
    return span;
  });
