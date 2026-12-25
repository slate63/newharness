import { diffLines } from "diff";
import { estimateTokens } from "../conversation/tokens.ts";

/**
 * One file of a change. `before` is null for a new file and where only the new text could be had, `after` is null for a deleted file.
 * `diff` has the form git gives it. It can be empty or cut short, so the two texts are compared anew where both are there.
 */
export type ChangedFile = { path: string; before: string | null; after: string | null; diff: string };
/**
 * A part of one file that is small enough to ask a model about. `from` and `to` are the first and last line of the new file in `text`.
 * `changed` holds the numbers of the lines that are new or changed, and for lines that were only removed the number of the line that now stands in their place.
 * `names` are what the changed lines and the head above them declare.
 */
export type Piece = { path: string; from: number; to: number; text: string; changed: number[]; names: string[] };

const lockFiles = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.lock", "poetry.lock", "uv.lock", "composer.lock", "Gemfile.lock", "go.sum"]);
/** A file whose lines are longer than this on average was not written by a person. */
const longestAverage = 300;
/** One line of this length is more than a piece can hold, whatever the rest of the file looks like. */
const longestLine = 10_000;

/** Why a file is not reviewed, or nothing when it is: lock files, generated and minified files, and files that are no text. */
export function leftOut(file: ChangedFile): string | undefined {
  if (lockFiles.has(file.path.slice(file.path.lastIndexOf("/") + 1))) return "lock file";
  const text = file.after ?? file.before;
  if (/^(?:Binary files .* differ|GIT binary patch)$/m.test(file.diff)) return "binary";
  // Neither text nor a single changed line: there is nothing that could be read.
  if (text === null) return /^@@ /m.test(file.diff) ? undefined : "binary";
  if (text.includes("\0")) return "binary";
  const lines = text.split("\n");
  if (lines.slice(0, 5).some((line) => line.includes("@generated") || line.includes("DO NOT EDIT"))) return "generated";
  if (text.length / lines.length > longestAverage || lines.some((line) => line.length > longestLine)) return "minified";
  return undefined;
}

const mostChanged = 60;
/** Changes closer than this are looked at together. */
const apart = 10;
const above = 40, below = 20;
/** Comparing two texts that have nothing in common takes long, and nothing else goes on meanwhile. */
const longestMs = 2000;
const mostNames = 8;

/** Which lines of the new file are new, and which old lines went before which line of the new file. */
type Marks = { added: Set<number>; removed: Map<number, string[]> };
type Row = { n: number | null; mark: "+" | "-" | " "; text: string };

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}
function remove(marks: Marks, before: number, text: string): void {
  const there = marks.removed.get(before);
  if (there) there.push(text);
  else marks.removed.set(before, [text]);
}

/** Reads the hunks of a difference. Nothing when it has none or stops in the middle of one. */
function fromDiff(diff: string): Marks | undefined {
  const marks: Marks = { added: new Set(), removed: new Map() };
  const lines = diff.split("\n");
  let found = false;
  for (let at = 0; at < lines.length; at += 1) {
    const head = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[at] ?? "");
    if (!head) continue;
    found = true;
    let old = Number(head[1] ?? 1), now = Number(head[3] ?? 1);
    // A hunk that adds nothing names the line it follows.
    let n = Number(head[2]) + (now === 0 ? 1 : 0);
    while (old > 0 || now > 0) {
      at += 1;
      const line = lines[at];
      if (line === undefined) return undefined;
      if (line.startsWith("\\")) continue;
      if (line.startsWith("+")) { marks.added.add(n); n += 1; now -= 1; }
      else if (line.startsWith("-")) { remove(marks, n, line.slice(1).replace(/\r$/, "")); old -= 1; }
      else if (line.startsWith(" ") || line === "") { n += 1; old -= 1; now -= 1; }
      else return undefined;
    }
  }
  return found ? marks : undefined;
}

/** Compares the two texts line by line. Nothing when that takes too long. */
function fromTexts(before: string, after: string): Marks | undefined {
  const parts = diffLines(before, after, { timeout: longestMs });
  if (!parts) return undefined;
  const marks: Marks = { added: new Set(), removed: new Map() };
  let n = 1;
  for (const part of parts) {
    const lines = linesOf(part.value);
    if (part.removed) for (const line of lines) remove(marks, n, line);
    else {
      if (part.added) for (let line = n; line < n + lines.length; line += 1) marks.added.add(line);
      n += lines.length;
    }
  }
  return marks;
}

/** Everything out and everything in: right, though not short. */
function allOf(before: string, after: string): Marks {
  const marks: Marks = { added: new Set(linesOf(after).map((_line, at) => at + 1)), removed: new Map() };
  for (const line of linesOf(before)) remove(marks, 1, line);
  return marks;
}

function marksOf(file: ChangedFile, after: string): Marks {
  if (file.before === null) return fromDiff(file.diff) ?? allOf("", after);
  return fromTexts(file.before, after) ?? fromDiff(file.diff) ?? allOf(file.before, after);
}

const isBlank = (text: string): boolean => text.trim() === "";
const indentOf = (text: string): number => { let width = 0; for (const sign of text) { if (sign === " ") width += 1; else if (sign === "\t") width += 4; else break; } return width; };

/** A block with more changed lines than a piece may have, cut at a blank line of its second half, else at the last line that fits. */
function cut(rows: readonly Row[], block: number[]): number[][] {
  const parts: number[][] = [];
  let rest = block;
  while (rest.length > mostChanged) {
    const first = rest[mostChanged / 2] ?? 0, last = rest[mostChanged - 1] ?? 0;
    let end = mostChanged;
    for (let at = last; at > first; at -= 1) {
      if (!isBlank(rows[at]?.text ?? "x")) continue;
      const next = rest.findIndex((row) => row > at);
      if (next > 0) end = next;
      break;
    }
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  parts.push(rest);
  return parts;
}

/** The row with a number that stands where this row is: itself, or for a removed line the next line of the new file, or the last one. */
function standsAt(rows: readonly Row[], at: number): number | undefined {
  for (let to = at; to < rows.length; to += 1) if (typeof rows[to]?.n === "number") return to;
  for (let to = at - 1; to >= 0; to -= 1) if (typeof rows[to]?.n === "number") return to;
  return undefined;
}

const declared = /(?:^|[^\p{L}\p{N}_$.])(?:function\*?|def|class|interface|type|enum|struct|trait|impl|fn|func|const|let|var|val|module|namespace|record)\s+(?:\([^)]*\)\s*)?([\p{L}_$][\p{L}\p{N}_$]*)/gu;
/** The head of a method in a class: words like `async`, a name, arguments that are closed on the same line, and an opening brace at the end. A call that opens a function is none. */
const methodHead = /^\s*(?:(?:public|private|protected|internal|static|async|override|abstract|final|export|pub|get|set)\s+)*[#*]?([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^()]*>)?\((?:[^()]|\([^()]*\))*\)\s*(?::[^{=]*|->[^{=]*)?\{\s*$/u;
const noNames = new Set(["if", "for", "while", "switch", "catch", "function", "return", "else", "do", "try", "with", "await", "new", "typeof", "match", "when", "foreach", "using", "lock", "synchronized"]);
/** Names that these lines declare, so that the places which use them can be found. */
function namesIn(texts: readonly string[]): string[] {
  const names = new Set<string>();
  for (const text of texts) {
    for (const found of text.matchAll(declared)) if (found[1]) names.add(found[1]);
    const method = methodHead.exec(text)?.[1];
    if (method) names.add(method);
  }
  return [...names].filter((name) => name.length >= 3 && !noNames.has(name)).slice(0, mostNames);
}

const render = (row: Row, width: number): string => `${(row.n === null ? "" : String(row.n)).padStart(width)} ${row.mark} ${row.text}`;

/**
 * The changed rows of `part` with what surrounds them: upwards to the nearest line that says something and is indented less than every changed line,
 * which in a method is its head, and downwards a fixed number of lines.
 */
function build(path: string, rows: readonly Row[], part: readonly number[], up: number, down: number): Piece | undefined {
  const first = part[0], last = part.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const indent = Math.min(...part.map((at) => rows[at]?.text ?? "").filter((text) => !isBlank(text)).map(indentOf));
  let start = first, head: Row | undefined;
  for (let at = first - 1; at >= 0 && first - at <= up; at -= 1) {
    const row = rows[at];
    if (!row) break;
    start = at;
    if (row.mark !== "-" && !isBlank(row.text) && indentOf(row.text) < indent) { head = row; break; }
  }
  let end = Math.min(rows.length - 1, last + down);
  const changed = new Set<number>();
  for (const at of part) {
    const to = standsAt(rows, at);
    const n = to === undefined ? undefined : rows[to]?.n;
    if (to === undefined || typeof n !== "number") continue;
    changed.add(n);
    start = Math.min(start, to);
    end = Math.max(end, to);
  }
  const shown = rows.slice(start, end + 1);
  const numbers = shown.flatMap((row) => (row.n === null ? [] : [row.n]));
  const from = numbers[0], to = numbers.at(-1);
  if (from === undefined || to === undefined) return undefined;
  const width = String(to).length;
  return {
    path, from, to,
    text: shown.map((row) => render(row, width)).join("\n"),
    changed: [...changed].sort((a, b) => a - b),
    names: namesIn([...(head ? [head.text] : []), ...part.map((at) => rows[at]?.text ?? "")]),
  };
}

/** Makes pieces that fit: a part that is too long is halved, and a single line gets less around it. The last try is returned even when it is too long, and the caller sees that. */
function fit(path: string, rows: readonly Row[], part: readonly number[], tokens: number): Piece[] {
  const whole = build(path, rows, part, above, below);
  if (!whole) return [];
  if (estimateTokens(whole.text) <= tokens) return [whole];
  if (part.length > 1) {
    const half = Math.ceil(part.length / 2);
    return [...fit(path, rows, part.slice(0, half), tokens), ...fit(path, rows, part.slice(half), tokens)];
  }
  const less = build(path, rows, part, 10, 5);
  if (less && estimateTokens(less.text) <= tokens) return [less];
  return [build(path, rows, part, 0, 0) ?? whole];
}

/**
 * Cuts the change of one file into pieces of at most 60 changed lines and about `limits.tokens` tokens.
 * Lines keep their numbers in the new file. A new or changed line has `+` after its number, a removed one has `-` and no number.
 * A deleted file gives no piece, because nothing of it is left to point at.
 */
export function piecesOf(file: ChangedFile, limits: { tokens: number }): Piece[] {
  if (file.after === null) return [];
  const lines = linesOf(file.after);
  if (lines.length === 0) return [];
  const marks = marksOf(file, file.after);
  const rows: Row[] = [];
  for (let n = 1; n <= lines.length + 1; n += 1) {
    for (const text of marks.removed.get(n) ?? []) rows.push({ n: null, mark: "-", text });
    if (n <= lines.length) rows.push({ n, mark: marks.added.has(n) ? "+" : " ", text: lines[n - 1] ?? "" });
  }
  const blocks: number[][] = [];
  rows.forEach((row, at) => {
    if (row.mark === " ") return;
    const block = blocks.at(-1), before = block?.at(-1);
    if (block && before !== undefined && at - before < apart) block.push(at);
    else blocks.push([at]);
  });
  return blocks.flatMap((block) => cut(rows, block)).flatMap((part) => fit(file.path, rows, part, limits.tokens));
}

/** The lines of the new file that a piece shows, by their number. Removed lines have none and are not among them. */
export function shownLines(piece: Piece): Map<number, string> {
  const width = String(piece.to).length;
  const lines = new Map<number, string>();
  for (const row of piece.text.split("\n")) {
    const number = row.slice(0, width).trim();
    if (/^\d+$/.test(number)) lines.set(Number(number), row.slice(width + 3));
  }
  return lines;
}
