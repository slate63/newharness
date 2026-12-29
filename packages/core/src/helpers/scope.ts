import { posix } from "node:path";

/**
 * The files a helper may change, as paths or patterns under /workspace. Null means every file, an empty list none.
 * In a pattern `*`, `?`, `**` and `{a,b}` are special; anything else, such as `[id]` or `(group)`, stands for itself.
 * A path without them is that file, or that folder and everything in it. Hidden names are matched like any other.
 */
export type WritableFiles = readonly string[] | null;

const root = "/workspace";
const mostFiles = 100;
const longest = 300;
const mostChoices = 64;

/** Any number of characters in a name, or of folders in a path. */
const many = Symbol("many");
const one = Symbol("one");
type Name = readonly (string | typeof one | typeof many)[];
type Path = readonly (Name | typeof many)[];

/** Whether two sequences can stand for the same thing. A table, so no pattern can make it slow. */
function meets<T>(a: readonly (T | typeof many)[], b: readonly (T | typeof many)[], same: (a: T, b: T) => boolean): boolean {
  let below: boolean[] = [];
  for (let i = a.length; i >= 0; i--) {
    const row: boolean[] = [];
    for (let j = b.length; j >= 0; j--) {
      const x = a[i];
      const y = b[j];
      row[j] = (i === a.length && j === b.length)
        || (x === many && (below[j] === true || (j < b.length && row[j + 1] === true)))
        || (y === many && (row[j + 1] === true || (i < a.length && below[j] === true)))
        || (x !== undefined && y !== undefined && x !== many && y !== many && below[j + 1] === true && same(x as T, y as T));
    }
    below = row;
  }
  return below[0] === true;
}
const sameName = (a: Name, b: Name) => (a.length === b.length || a.includes(many) || b.includes(many)) && meets<string | typeof one>(a, b, (x, y) => x === one || y === one || x === y);
const samePath = (a: Path, b: Path) => meets<Name>(a, b, sameName);

/** The path below /workspace, or undefined when it is somewhere else or steps upwards. */
function below(path: string): string[] | undefined {
  const inner = path === root || path === "~" ? "" : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.startsWith("~/") ? path.slice(2) : path;
  const names = inner.split("/");
  if (inner.startsWith("/") || names.includes("..") || [...inner].some((c) => c < " " || c === "\\")) return undefined;
  return names.filter((name) => name !== "" && name !== ".");
}

function choices(pattern: string): string[] | undefined {
  let open = [pattern];
  for (;;) {
    const next = open.flatMap((text) => {
      const match = /\{([^{}]*,[^{}]*)\}/.exec(text);
      return match ? (match[1] as string).split(",").map((choice) => text.slice(0, match.index) + choice + text.slice(match.index + match[0].length)) : [text];
    });
    if (next.length > mostChoices) return undefined;
    if (next.length === open.length && next.every((text, index) => text === open[index])) return next;
    open = next;
  }
}

/** Undefined when the pattern is not one that can be used. */
function parse(pattern: string): Path[] | undefined {
  if (!pattern.trim() || pattern.length > longest) return undefined;
  const paths: Path[] = [];
  for (const choice of choices(pattern.trim()) ?? [".."]) {
    const names = below(choice);
    if (!names) return undefined;
    const path = names.map((name) => (name === "**" ? many : [...name].map((c) => (c === "*" ? many : c === "?" ? one : c))));
    paths.push(!/[*?]/.test(choice) || choice.endsWith("/") ? [...path, many] : path);
  }
  return paths;
}
/** Lists are read once; they do not change after a helper has started. */
const known = new WeakMap<readonly string[], Path[]>();
function pathsOf(files: readonly string[]): Path[] {
  let paths = known.get(files);
  if (!paths) known.set(files, (paths = files.flatMap((file) => parse(file) ?? [])));
  return paths;
}
const literal = (names: string[]): Path => names.map((name) => [...name]);

/** Whether a helper with these files may change this one. The names must be the same to the letter. */
export function mayWrite(files: WritableFiles, path: string): boolean {
  const names = below(path);
  if (!names) return false;
  return files === null || pathsOf(files).some((entry) => samePath(entry, literal(names)));
}
/** How many patterns a list stands for when each choice in braces is counted. Each costs time at every path. */
export const countOf = (files: readonly string[]): number => pathsOf(files).length;
/** Whether everything in this folder may be changed. */
export function mayWriteAll(files: WritableFiles, folder: string): boolean {
  const names = below(folder);
  if (!names) return false;
  return files === null || pathsOf(files).some((entry) => entry.at(-1) === many && samePath(entry, literal(names)));
}
/** Whether something in this folder may be changed. */
export function mayWriteBelow(files: WritableFiles, folder: string): boolean {
  const names = below(folder);
  if (!names) return false;
  return files === null || pathsOf(files).some((entry) => samePath(entry, [...literal(names), many]));
}

/**
 * Whether two helpers could change the same file. Leans towards yes: names that differ only in case or in how
 * an accent is written can be one file on some disks, and a file cannot take the place of the other's folder.
 */
export function overlap(a: WritableFiles, b: WritableFiles): boolean {
  if (a?.length === 0 || b?.length === 0) return false;
  if (a === null || b === null) return true;
  const plain = (text: string) => text.normalize("NFKC").toUpperCase().normalize("NFKC");
  // Changing case can change how long a name is, so here `?` counts as `*`.
  const loose = (pattern: string) => parse(plain(pattern.replace(/^\s*(\/workspace(?=\/|$)|~(?=\/|$))\/*/, "") || "**"))?.map((path): Path => [...path.map((name) => (name === many ? many : name.map((c) => (c === one ? many : c)))), many]);
  return a.some((left) => b.some((right) => {
    const [x, y] = [loose(left), loose(right)];
    return !x || !y || x.some((p) => y.some((q) => samePath(p, q)));
  }));
}

/** Why a list of files cannot be used, in words for the model that wrote it. */
export function filesProblem(files: readonly string[]): string | undefined {
  if (!files.length) return "files is empty. Name the files or folders it may change, or leave files out.";
  if (files.length > mostFiles) return `files has ${files.length} entries; the most is ${mostFiles}. Name folders instead.`;
  const wrong = files.find((file) => !parse(file));
  return wrong === undefined ? undefined : `"${wrong.slice(0, 200)}" cannot be used in files. Give paths or patterns inside ${root}, such as src/app.ts, src/pages or src/**/*.css, without "..".`;
}
/** What a helper with these files is told when it tries to change others. */
export const limitOf = (files: WritableFiles): string => (files?.length ? `You may change only: ${listFiles(files, 20)}.` : "You may change nothing in /workspace.");
/** The list as a sentence can carry it. With `most`, the rest is left to the brief, which names them all. */
export function listFiles(files: readonly string[], most = files.length): string {
  const shown = files.slice(0, most).map((file) => posix.join(root, file.trim().replace(/^(\/workspace(?=\/|$)|~(?=\/|$))/, "")));
  return shown.join(", ") + (files.length > shown.length ? `, and ${files.length - shown.length} more that your instructions name` : "");
}
