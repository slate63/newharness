import type { FileChange } from "@newharness/protocol";
import { formatPatch, OMIT_HEADERS, structuredPatch } from "diff";

export type Leaf = "file" | "run" | "link";
/** One side of a file. `read` gives nothing when its bytes cannot be had any more. */
export type Side = { kind: Leaf; size: number; read: () => Promise<Buffer | undefined> };

const largest = 1024 * 1024;
const longestDiff = 400_000;
/** Of all together: they lie in memory until they are sent, and nobody is shown nearly as much. */
const mostTogether = 10_000_000;
/** Files that have nothing in common are the slowest to compare, and the least worth it. */
const longestMs = 2000;
const longestTogetherMs = 60_000;

const modes = { file: "100644", run: "100755", link: "120000" } as const;
/** Whether git, too, would take a file that begins so for text. */
export const isText = (bytes: Buffer): boolean => !bytes.subarray(0, 8000).includes(0);
async function textOf(side: Side | undefined): Promise<string | undefined> {
  if (!side) return "";
  if (side.size > largest) return undefined;
  const bytes = await side.read();
  return !bytes || bytes.length > largest || !isText(bytes) ? undefined : bytes.toString();
}
/** Everything out and everything in: right, though not short. */
function allOfIt(before: string, after: string): string {
  const lines = (text: string, sign: string) => { const each = text.split("\n"); const last = each.pop(); return [...each.map((line) => sign + line), ...(last ? [sign + last, "\\ No newline at end of file"] : [])]; };
  const [out, into] = [lines(before, "-"), lines(after, "+")];
  const place = (all: string[]) => { const count = all.filter((line) => !line.startsWith("\\")).length; return `${count ? 1 : 0},${count}`; };
  return `${[`@@ -${place(out)} +${place(into)} @@`, ...out, ...into].join("\n")}\n`;
}
function hunksOf(before: string, after: string, timeout: number): { text: string; added: number; removed: number } {
  if (before === after) return { text: "", added: 0, removed: 0 };
  const patch = structuredPatch("", "", before, after, undefined, undefined, { context: 3, timeout });
  const text = patch ? formatPatch(patch, OMIT_HEADERS) : allOfIt(before, after);
  const lines = patch ? patch.hunks.flatMap((hunk) => hunk.lines) : text.split("\n").slice(1);
  return { text, added: lines.filter((line) => line.startsWith("+")).length, removed: lines.filter((line) => line.startsWith("-")).length };
}

/** Describes changes in the form git has for them. `mostMs`: the longest that one file may take, because nothing else goes on meanwhile in the same thread. */
export function describer(mostMs = longestMs): (path: string, before: Side | undefined, after: Side | undefined) => Promise<FileChange> {
  let left = mostTogether;
  const end = Date.now() + longestTogetherMs;
  return async (path, before, after) => {
    const status = !before ? "added" : !after ? "deleted" : "modified";
    const [old, now] = [await textOf(before), await textOf(after)];
    if (old === undefined || now === undefined) return { path, status, binary: true, added: 0, removed: 0, diff: "" };
    const { text, added, removed } = hunksOf(old, now, Date.now() < end ? mostMs : 1);
    // A name with a line end in it would look like the next line.
    const name = (side: string) => (/[\p{Cc}"\\]/u.test(path) ? JSON.stringify(`${side}/${path}`) : `${side}/${path}`);
    const mode = !before ? [`new file mode ${modes[(after as Side).kind]}`] : !after ? [`deleted file mode ${modes[before.kind]}`] : before.kind === after.kind ? [] : [`old mode ${modes[before.kind]}`, `new mode ${modes[after.kind]}`];
    const names = text ? [`--- ${before ? name("a") : "/dev/null"}`, `+++ ${after ? name("b") : "/dev/null"}`] : [];
    const diff = left > 0 ? `${[`diff --git ${name("a")} ${name("b")}`, ...mode, ...names].join("\n")}\n${text}`.slice(0, longestDiff) : "";
    left -= diff.length;
    return { path, status, binary: false, added, removed, diff };
  };
}
