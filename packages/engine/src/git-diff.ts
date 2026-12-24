import { diffArrays } from "diff";

const [context, longestLook] = [3, 5000];
/** A line that begins like this names what follows it. */
const names = /^[A-Za-z_$]/;
/** Each letter stands for one byte. */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
type Change = { from: number; gone: number; to: number; came: number };

function changesOf(before: string[], now: string[]): Change[] {
  let start = 0, end = 0;
  while (start < before.length && start < now.length && before[start] === now[start]) start++;
  while (end < before.length - start && end < now.length - start && before[before.length - 1 - end] === now[now.length - 1 - end]) end++;
  const [left, right] = [before.slice(start, before.length - end), now.slice(start, now.length - end)];
  if (!left.length && !right.length) return [];
  const parts = left.length && right.length ? diffArrays(left, right, { timeout: longestLook }) : undefined;
  // Too different to be compared line by line.
  if (!parts) return [{ from: start, gone: left.length, to: start, came: right.length }];
  const changes: Change[] = [];
  let [from, to] = [start, start];
  let open: Change | undefined;
  for (const { added, removed, value } of parts) {
    if (!added && !removed) { from += value.length; to += value.length; open = undefined; continue; }
    if (!open) changes.push(open = { from, gone: 0, to, came: 0 });
    if (removed) { open.gone += value.length; from += value.length; } else { open.came += value.length; to += value.length; }
  }
  return changes;
}

const isBlank = (line: string | undefined) => line === undefined || !line.trim();
/** How well a change may begin or end before this line: where the text is least indented, and after an empty line. */
function costAt(lines: string[], at: number): number {
  let next = at;
  while (next < lines.length && isBlank(lines[next])) next++;
  const indent = next < lines.length ? (/^[ \t]*/.exec(lines[next] as string)?.[0].replaceAll("\t", "        ").length ?? 0) : 0;
  return indent * 10 + (at === 0 || isBlank(lines[at - 1]) ? 0 : 5) + (next - at);
}
/** Lines that only came or only went can often be shown in several places. They are put where a person would look for them: as far down as they go, but not across a better beginning. */
function placed(change: Change, before: string[], now: string[], [least, most]: [number, number]): Change {
  const [lines, at, length] = change.gone ? [before, change.from, change.gone] : [now, change.to, change.came];
  let [up, down] = [0, 0];
  while (up < least && lines[at - up - 1] === lines[at + length - up - 1]) up++;
  while (down < most && lines[at + down] === lines[at + length + down]) down++;
  let best = down;
  const cost = (shift: number) => costAt(lines, at + shift) + costAt(lines, at + shift + length);
  if (up + down <= 100) for (let shift = down - 1; shift >= -up; shift--) if (cost(shift) < cost(best)) best = shift;
  return { ...change, from: change.from + best, to: change.to + best };
}

export type TextDiff = { added: number; removed: number; /** The hunks as git writes them, in letters that each stand for a byte. */ hunks: string };
export function textDiff(old: string, text: string): TextDiff {
  const [before, now] = [linesOf(old), linesOf(text)];
  const found = changesOf(before, now);
  const changes: Change[] = [];
  found.forEach((change, index) => {
    const [last, next] = [changes.at(-1), found[index + 1]];
    // Never so far that it would touch the change beside it.
    const room: [number, number] = [change.from - (last ? last.from + last.gone + 1 : 0), (next ? next.from - 1 : before.length) - (change.from + change.gone)];
    changes.push(change.gone && change.came ? change : placed(change, before, now, [Math.max(0, room[0]), Math.max(0, room[1])]));
  });
  let hunks = "";
  const put = (sign: string, line: string) => { hunks += line.endsWith("\n") ? sign + line : `${sign}${line}\n\\ No newline at end of file\n`; };
  const place = (start: number, length: number) => (length === 1 ? String(start + 1) : `${length ? start + 1 : start},${length}`);
  for (let index = 0; index < changes.length;) {
    const first = changes[index] as Change;
    let last = first;
    for (index++; index < changes.length; index++) { const next = changes[index] as Change; if (next.from - (last.from + last.gone) > 2 * context) break; last = next; }
    const start = Math.max(0, first.from - context);
    const end = Math.min(before.length, last.from + last.gone + context);
    const lead = first.from - start;
    const came = last.to + last.came + (end - last.from - last.gone) - (first.to - lead);
    let heading = "";
    for (let at = start - 1; at >= 0; at--) if (names.test(before[at] as string)) { heading = ` ${(before[at] as string).slice(0, 80).trimEnd()}`; break; }
    hunks += `@@ -${place(start, end - start)} +${place(first.to - lead, came)} @@${heading}\n`;
    let at = start;
    for (const change of changes.slice(changes.indexOf(first), index)) {
      for (; at < change.from; at++) put(" ", before[at] as string);
      for (; at < change.from + change.gone; at++) put("-", before[at] as string);
      for (let line = change.to; line < change.to + change.came; line++) put("+", now[line] as string);
    }
    for (; at < end; at++) put(" ", before[at] as string);
  }
  return { added: changes.reduce((sum, { came }) => sum + came, 0), removed: changes.reduce((sum, { gone }) => sum + gone, 0), hunks };
}
