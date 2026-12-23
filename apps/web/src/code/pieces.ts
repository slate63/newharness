import type { Mark } from "./marks.ts";

/** The text cut at its marks. Put together, the pieces are always the text: a mark that does not fit it is left out. */
export function coloured(text: string, marks: readonly Mark[]): (string | { text: string; kind: Mark["kind"] })[] {
  const pieces: (string | { text: string; kind: Mark["kind"] })[] = [];
  let at = 0;
  for (const { from, to, kind } of marks) {
    if (from < at || to <= from || to > text.length) continue;
    if (from > at) pieces.push(text.slice(at, from));
    pieces.push({ text: text.slice(from, to), kind });
    at = to;
  }
  if (at < text.length) pieces.push(text.slice(at));
  return pieces;
}
