/** How a text from outside is shown, so that the person sees everything that is in it. */

/** `isCode`: this stands in place of what could not be seen. It is drawn in another way, so that a text cannot imitate it. */
export type Piece = { text: string; isCode: boolean };

/**
 * Characters that show nothing, look like a space, or turn the direction of others; and marks beyond the fourth on one letter, which could cover the
 * lines around it.
 */
const unseen = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}|(?<=\p{M}{4})\p{M}/u;
const inLines = new RegExp(`(?<gap>[ \\t]{81,})|(?!\\t)(?:${unseen.source})`, "gu");
const inOneLine = new RegExp(`(?<gap> {21,})|(?:${unseen.source})`, "gu");
const codeOf = (character: string): string => `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

/** One line of a text. In a title or a path (`isAlone`) a line end and a tab are shown as codes too. */
export function piecesOf(line: string, isAlone: boolean): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const found of line.matchAll(isAlone ? inOneLine : inLines)) {
    if (found.index > from) pieces.push({ text: line.slice(from, found.index), isCode: false });
    pieces.push({ text: found.groups?.gap === undefined ? codeOf(found[0]) : `${found[0].length} spaces`, isCode: true });
    from = found.index + found[0].length;
  }
  if (from < line.length) pieces.push({ text: line.slice(from), isCode: false });
  return pieces;
}

/** The same text without what `piecesOf` would show as a code. What only looks like a space becomes one, and a long gap a short one. */
export const withoutUnseen = (line: string, isAlone: boolean): string =>
  piecesOf(line.replace(/\p{Zs}|\u2800/gu, " ").replace(/[ \t]{21,}/g, " "), isAlone).filter(({ isCode }) => !isCode).map(({ text }) => text).join("");

export type Line = { sign: "+" | "-" | ""; pieces: Piece[] };
/** As many empty lines may follow each other before they are counted instead. Otherwise the part that matters could be pushed out of sight. */
const mostEmpty = 8;

export function linesOf(text: string, isDiff: boolean): Line[] {
  const lines: Line[] = [];
  let empty: Line[] = [];
  const settle = (): void => {
    if (empty.length > mostEmpty) lines.push({ sign: empty[0]?.sign ?? "", pieces: [{ text: `${empty.length} empty lines`, isCode: true }] });
    else for (const each of empty) lines.push(each);
    empty = [];
  };
  for (const line of text.split("\n")) {
    const first = line[0], sign = isDiff && (first === "+" || first === "-") ? first : "";
    const made: Line = { sign, pieces: piecesOf(line, false) };
    const isEmpty = !(sign ? line.slice(1) : line).trim();
    if (!isEmpty || empty[0]?.sign !== sign) settle();
    if (isEmpty) empty.push(made); else lines.push(made);
  }
  settle();
  return lines;
}
