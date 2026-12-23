/** Offsets are UTF-16 positions in the text. Lines end in \n. */
export type TextChange = [from: number, to: number, insert: string];

/** Applies ascending changes that do not overlap. Throws a RangeError otherwise. */
export function applyChanges(text: string, changes: TextChange[]): string {
  const parts: string[] = [];
  let kept = 0;
  for (const [from, to, insert] of changes) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < kept || to < from || to > text.length) throw new RangeError(`The change from ${from} to ${to} does not fit.`);
    parts.push(text.slice(kept, from), insert);
    kept = to;
  }
  return parts.join("") + text.slice(kept);
}
