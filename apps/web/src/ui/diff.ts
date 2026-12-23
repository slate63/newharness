import type { Mark } from "../code/marks.ts";

/** Reading a unified diff. */
export type DiffLine = { kind: "added" | "removed" | "same" | "place" | "note"; text: string; before: number | null; after: number | null };

export function parseDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let before = 0;
  let after = 0;
  let inside = false;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const place = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (place) {
      before = Number(place[1]);
      after = Number(place[2]);
      inside = true;
      lines.push({ kind: "place", text: line, before: null, after: null });
    } else if (line.startsWith("diff --git ")) inside = false; // The next file of a longer diff begins.
    else if (!inside && /^(diff |index |--- |\+\+\+ |new file|deleted file|old mode|new mode|similarity|rename )/.test(line)) continue;
    else if (line.startsWith("\\")) lines.push({ kind: "note", text: line.slice(2), before: null, after: null });
    else if (line.startsWith("+")) lines.push({ kind: "added", text: line.slice(1), before: null, after: inside ? after++ : null });
    else if (line.startsWith("-")) lines.push({ kind: "removed", text: line.slice(1), before: inside ? before++ : null, after: null });
    else lines.push({ kind: "same", text: line.startsWith(" ") ? line.slice(1) : line, before: inside ? before++ : null, after: inside ? after++ : null });
  }
  return lines;
}

/** The passages of a diff. Between two of them a part of the file is left out. */
export function hunksOf(lines: DiffLine[]): DiffLine[][] {
  const hunks: DiffLine[][] = [];
  for (const line of lines) {
    const last = hunks.at(-1);
    if (last && line.kind !== "place") last.push(line);
    else hunks.push([line]);
  }
  return hunks;
}

/** The lines from one place in a diff to another, with their numbers. They are read from the text after, unless only removed lines are among them: then they are the earlier ones. */
export function linesPicked(lines: readonly DiffLine[], from: number, to: number): { side: "old" | "new"; from: number; to: number; quote: string } {
  const picked = lines.slice(from, to + 1);
  const isOld = picked.some(({ kind }) => kind === "removed") && !picked.some(({ kind }) => kind === "added");
  const own = picked.flatMap(({ before, after, text }) => { const number = isOld ? before : after; return number === null ? [] : [{ number, text }]; });
  return { side: isOld ? "old" : "new", from: own.at(0)?.number ?? 1, to: own.at(-1)?.number ?? 1, quote: own.map(({ text }) => text).join("\n") };
}

type Sides<Of> = { before: Of; after: Of };
const isCode = ({ kind }: DiffLine): boolean => kind !== "place" && kind !== "note";

/** The text before and the text after, and for every line the side it is read from and where it begins there. A line that is the same on both is read from the text after. */
export function sidesOf(lines: DiffLine[]): Sides<string> & { at: { side: "before" | "after"; from: number }[] } {
  const parts: Sides<string[]> = { before: [], after: [] };
  const length = { before: 0, after: 0 };
  const at = lines.map((line) => {
    const side = line.kind === "removed" ? "before" as const : "after" as const;
    const place = { side, from: length[side] };
    if (!isCode(line)) return place;
    for (const each of ["before", "after"] as const) {
      if (each !== side && line.kind !== "same") continue;
      parts[each].push(line.text, "\n");
      length[each] += line.text.length + 1;
    }
    return place;
  });
  return { before: parts.before.join(""), after: parts.after.join(""), at };
}

/** The marks of both sides handed to the lines they are in, by their places in the line. Places in the file and notes are no code and get none. */
export function marksByLine(lines: DiffLine[], { at }: Pick<ReturnType<typeof sidesOf>, "at">, marks: Sides<readonly Mark[]>): Mark[][] {
  const next = { before: 0, after: 0 };
  return lines.map((line, index) => {
    const place = at[index];
    const found: Mark[] = [];
    if (!place || !line.text || !isCode(line)) return found;
    const { side, from } = place;
    const to = from + line.text.length;
    while ((marks[side][next[side]]?.to ?? Infinity) <= from) next[side]++;
    for (let i = next[side]; i < marks[side].length; i++) {
      const mark = marks[side][i];
      if (!mark || mark.from >= to) break;
      found.push({ from: Math.max(mark.from, from) - from, to: Math.min(mark.to, to) - from, kind: mark.kind });
    }
    return found;
  });
}

export function countDiff(diff: string): { added: number; removed: number } {
  const lines = parseDiff(diff);
  return { added: lines.filter((line) => line.kind === "added").length, removed: lines.filter((line) => line.kind === "removed").length };
}
