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

/** The marks of a text handed to its lines, by their places in the line. One that goes over several lines is cut at their ends. */
export function marksInLines(lines: readonly string[], marks: readonly Mark[]): Mark[][] {
  let from = 0;
  let next = 0;
  return lines.map((line) => {
    const to = from + line.length;
    const found: Mark[] = [];
    while ((marks[next]?.to ?? Infinity) <= from) next++;
    for (let index = next; ; index++) {
      const mark = marks[index];
      if (!line || !mark || mark.from >= to) break;
      found.push({ from: Math.max(mark.from, from) - from, to: Math.min(mark.to, to) - from, kind: mark.kind });
    }
    from = to + 1;
    return found;
  });
}
