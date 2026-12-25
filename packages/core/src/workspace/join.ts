import { isUtf8 } from "node:buffer";
import { diff3Merge } from "node-diff3";

/** Larger ones are not joined by line. */
export const largestJoined = 1024 * 1024;
/** What a file says, or undefined when it cannot be joined by line. */
export function textIn(bytes: Uint8Array): string | undefined {
  return bytes.length > largestJoined || bytes.subarray(0, 8000).includes(0) || !isUtf8(bytes) ? undefined : Buffer.from(bytes).toString("utf8");
}
/** Each line with its own ending, so that nothing about them is changed. */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/**
 * Joins two versions of a text that both began with `base`, line by line. Where both changed the same lines, both stand there between the usual marks,
 * and `conflicts` counts those places.
 */
export function joinText(base: string, ours: string, theirs: string, names: { ours: string; theirs: string }): { text: string; conflicts: number } {
  const end = /\r\n/.test(ours) ? "\r\n" : "\n";
  // A mark stands on a line of its own, also after a last line that has no ending.
  const whole = (lines: readonly string[]) => { const text = lines.join(""); return text === "" || text.endsWith("\n") ? text : text + end; };
  // A name can hold a line break, which would end the mark early.
  const named = (name: string) => name.replace(/[\p{Cc}\u2028\u2029]/gu, " ");
  let conflicts = 0;
  const text = diff3Merge(linesOf(ours), linesOf(base), linesOf(theirs), { excludeFalseConflicts: true }).map(({ ok, conflict }) => {
    if (!conflict) return (ok ?? []).join("");
    conflicts++;
    return `<<<<<<< ${named(names.ours)}${end}${whole(conflict.a)}=======${end}${whole(conflict.b)}>>>>>>> ${named(names.theirs)}${end}`;
  }).join("");
  return { text, conflicts };
}
