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

export function countDiff(diff: string): { added: number; removed: number } {
  const lines = parseDiff(diff);
  return { added: lines.filter((line) => line.kind === "added").length, removed: lines.filter((line) => line.kind === "removed").length };
}
