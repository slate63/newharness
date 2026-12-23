import { applyChanges, type TextChange } from "@newharness/documents";

/** The lines from `from` up to `to` have become `lines`, which begin at `at` in the text after. */
type Hunk = { from: number; to: number; at: number; lines: string[] };
type Pair = [before: number, after: number];

type Range = [a: number, aEnd: number, b: number, bEnd: number];

/** The lines that are there once on both sides, as many as keep their order. */
function fixedPoints(before: string[], after: string[], [a, aEnd, b, bEnd]: Range, counts: (line: string) => boolean): Pair[] {
  const once = (lines: string[], from: number, to: number) => {
    const places = new Map<string, number>();
    for (let i = from; i < to; i++) if (counts(lines[i]!)) places.set(lines[i]!, places.has(lines[i]!) ? -1 : i);
    return places;
  };
  const places = once(after, b, bEnd);
  type Link = { pair: Pair; previous: Link | undefined };
  // The longest row that rises on both sides. `ends[n]` is the row of n + 1 pairs that ends earliest.
  const ends: Link[] = [];
  for (const [line, atA] of once(before, a, aEnd)) {
    const atB = places.get(line) ?? -1;
    if (atA < 0 || atB < 0) continue;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ends[middle]!.pair[1] < atB) low = middle + 1;
      else high = middle;
    }
    ends[low] = { pair: [atA, atB], previous: ends[low - 1] };
  }
  const row: Pair[] = [];
  for (let link = ends.at(-1); link; link = link.previous) row.push(link.pair);
  return row.reverse();
}

const hasWords = (line: string): boolean => /[\p{L}\p{N}]/u.test(line);

/** Which lines two texts have in common. Fixed points come first, and the lines between them are compared in the same way. */
function common(before: string[], after: string[]): Pair[] {
  const pairs: Pair[] = [];
  const open: Range[] = [[0, before.length, 0, after.length]];
  for (let range = open.pop(); range; range = open.pop()) {
    let [a, aEnd, b, bEnd] = range;
    while (a < aEnd && b < bEnd && before[a] === after[b]) pairs.push([a++, b++]);
    while (a < aEnd && b < bEnd && before[aEnd - 1] === after[bEnd - 1]) pairs.push([--aEnd, --bEnd]);
    if (a === aEnd || b === bEnd) continue;
    // Empty lines and brackets say little about what belongs together, so they count only where there is nothing else.
    let points = fixedPoints(before, after, [a, aEnd, b, bEnd], hasWords);
    if (!points.length) points = fixedPoints(before, after, [a, aEnd, b, bEnd], () => true);
    if (!points.length) continue;
    for (const [atA, atB] of points) {
      pairs.push([atA, atB]);
      open.push([a, atA, b, atB]);
      a = atA + 1;
      b = atB + 1;
    }
    open.push([a, aEnd, b, bEnd]);
  }
  return pairs.sort(([one], [other]) => one - other);
}

/** What differs between two texts. Where as many lines came as went, each is a change of its own. */
function hunksOf(before: string[], after: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let a = 0;
  let b = 0;
  for (const [atA, atB] of [...common(before, after), [before.length, after.length] as Pair]) {
    if (atA - a === atB - b) for (; a < atA; a++, b++) hunks.push({ from: a, to: a + 1, at: b, lines: [after[b]!] });
    else hunks.push({ from: a, to: atA, at: b, lines: after.slice(b, atB) });
    a = atA + 1;
    b = atB + 1;
  }
  return hunks;
}

const isSecondHalf = (text: string, at: number): boolean => { const unit = text.charCodeAt(at); return unit >= 0xdc00 && unit <= 0xdfff; };

/** The one change between two texts: what is left between the beginning and the end they share. */
export function onlyChange(before: string, after: string): TextChange | null {
  if (before === after) return null;
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (start && (isSecondHalf(before, start) || isSecondHalf(after, start))) start--;
  let end = 0;
  while (end < most - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  if (end && (isSecondHalf(before, before.length - end) || isSecondHalf(after, after.length - end))) end--;
  return [start, before.length - end, after.slice(start, after.length - end)];
}

/** Turns changes of lines, in order, into changes of characters. */
function inCharacters(text: string, lines: string[], hunks: Omit<Hunk, "at">[]): TextChange[] {
  const isEven = (hunk: (typeof hunks)[number]) => hunk.lines.length > 0 && hunk.lines.length === hunk.to - hunk.from;
  const joined: typeof hunks = [];
  for (const hunk of hunks) {
    const last = joined.at(-1);
    // Two that touch would both claim the line end between them.
    if (last && last.to === hunk.from && !isEven(last) && !isEven(hunk)) joined[joined.length - 1] = { from: last.from, to: hunk.to, lines: [...last.lines, ...hunk.lines] };
    else joined.push(hunk);
  }
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  return joined.flatMap(({ from, to, lines: added }): TextChange[] => {
    const [start, end] = [starts[from]!, starts[to]!];
    if (from === to) return !added.length ? [] : [to < lines.length ? [start, start, `${added.join("\n")}\n`] : [text.length, text.length, `\n${added.join("\n")}`]];
    if (!added.length) return [to < lines.length ? [start, end, ""] : [Math.max(start - 1, 0), text.length, ""]];
    const change = onlyChange(text.slice(start, end - 1), added.join("\n"));
    return change ? [[start + change[0], start + change[1], change[2]]] : [];
  });
}

/** The changes that lead from one text to another. Lines both have stay untouched, so a cursor in them keeps its place. */
export function changesBetween(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const lines = before.split("\n");
  return inCharacters(before, lines, hunksOf(lines, after.split("\n")));
}

const beginsWith = (lines: string[], beginning: string[]): boolean => beginning.length > 0 && beginning.every((line, index) => lines[index] === line);

/**
 * Moves `mine`, made on `base`, over `theirs`. The changes given back fit `theirs`. Where both changed the same line both are kept, theirs first,
 * and `clash` is the first such line, counted from 1 in the joined text.
 */
export function rebase(base: string, mine: TextChange[], theirs: string): { changes: TextChange[]; clash: number | null } {
  const lines = base.split("\n");
  const newest = theirs.split("\n");
  const others = hunksOf(lines, newest);
  const changes: Omit<Hunk, "at">[] = [];
  let clash: number | null = null;
  /** How many lines the joined text is longer than theirs so far, and how many it was where the change of theirs that was met last begins. */
  let longer = 0;
  let longerThere = 0;
  let met: Hunk | undefined;
  const change = (from: number, to: number, added: string[]) => {
    changes.push({ from, to, lines: added });
    longer += added.length - (to - from);
  };
  let next = 0;
  for (const hunk of hunksOf(lines, applyChanges(base, mine).split("\n"))) {
    while (others[next] && others[next]!.to <= hunk.from) next++;
    const before = others[next - 1];
    /** What of the base is still to be looked at, and where that is in their text. */
    let from = hunk.from;
    let place = from + (before ? before.at + before.lines.length - before.to : 0);
    let added = hunk.lines;
    // What both wrote alike is there once, for example after a save whose answer was lost.
    const twin = [before, others[next]].find((other) => other?.from === hunk.from && other.to === hunk.to);
    const isAlike = twin !== undefined && (beginsWith(added, twin.lines) || beginsWith(twin.lines, added));
    if (isAlike) added = added.slice(twin.lines.length);
    for (let i = next; i < others.length && others[i]!.from < hunk.to; i++) {
      const other = others[i]!;
      // Lines they left alone, which I changed or removed.
      if (from < other.from) change(place, place + other.from - from, []);
      if (other !== met) longerThere = longer;
      met = other;
      const isShared = Math.max(other.from, hunk.from) < Math.min(other.to, hunk.to);
      if (isShared && !isAlike && other.lines.length + hunk.lines.length > 0) clash ??= other.at + longerThere + 1;
      from = other.to;
      place = other.at + other.lines.length;
    }
    change(place, place + Math.max(hunk.to - from, 0), added);
  }
  return { changes: inCharacters(theirs, newest, changes), clash };
}

/** Where a place in the text is after the changes. The beginning of a line stays the beginning of that line when lines come before it. */
export function moved(position: number, changes: TextChange[]): number {
  let ahead = 0;
  for (const [from, to, insert] of changes) {
    if (from > position) break;
    if (from === to && from === position && !insert.endsWith("\n")) break;
    if (to > position) return from + ahead + Math.min(position - from, insert.length);
    ahead += insert.length - (to - from);
  }
  return position + ahead;
}
