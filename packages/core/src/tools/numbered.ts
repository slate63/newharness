/** `mark` stands around the lines, as for text from outside, and never around what says where to go on. */
type Wanted = { start: number; count?: number | undefined; outputCap: number; mark?: ((lines: string) => string) | undefined };

/**
 * Numbered lines from `start` on, filled to just under the cap, so the result is never cut in the middle, and behind them where to go on.
 * `lines` is how many the whole text has. When that is less than `start`, there is no text.
 */
export function numberedPart(whole: string, { start, count, outputCap, mark }: Wanted): { text: string; end: number; lines: number; range: string } {
  const lines = whole.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const around = mark?.("").length ?? 0;
  /** What a line takes once it is marked. */
  const size = (line: string): number => (mark ? mark(line).length - around : line.length);
  let room = Math.floor(outputCap / 0.29) - 300 - around;
  // What stands around the text must not be cut away, so there even a single line has to fit.
  const longest = mark ? Math.max(100, Math.min(2000, Math.floor(room * 0.8))) : 2000;
  const shown: string[] = [];
  for (const [index, line] of lines.slice(start - 1, count === undefined ? undefined : start - 1 + count).entries()) {
    const text = `${start + index}\t${line.length > longest ? `${line.slice(0, longest)}… [line cut, ${line.length} characters]` : line}`;
    room -= size(text) + 1;
    if (room < 0 && shown.length) break;
    shown.push(text);
  }
  const end = start + shown.length - 1;
  const part = shown.join("\n");
  const more = shown.length && end < lines.length ? `\n[Lines ${start} to ${end} of ${lines.length}. Continue with start: ${end + 1}.]` : "";
  return { text: shown.length ? (mark?.(part) ?? part) + more : "", end, lines: lines.length, range: `lines ${start} to ${end} of ${lines.length}` };
}
