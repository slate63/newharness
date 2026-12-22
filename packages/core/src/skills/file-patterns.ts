/** Beyond these a pattern fits nothing, so that no skill can hold up the server. */
const longestPath = 1024;
const longestPattern = 1000;
const mostAlternatives = 100;
/** Characters of all alternatives together. */
const longestTogether = 2500;

const any = -1;
const many = -2;
const dot = 46;
type CharacterSet = { not: boolean; ranges: [from: number, to: number][] };
/** The code of one character, `any` one, `many` of them, or one of a set. */
type Piece = number | CharacterSet;
type Part = "**" | Piece[];
/** A pattern that is not understood. */
class Unknown extends Error {}

/** `a{b,c}` as `ab` and `ac`. Counted while they are made, because a short pattern can name millions. */
function alternatives(pattern: string): string[] {
  let at = 0;
  const few = (count: number) => { if (count > mostAlternatives) throw new Unknown(); };
  const text = (inside: boolean): string[] => {
    let made = [""];
    for (;;) {
      const from = at;
      while (at < pattern.length && !(pattern[at] === "{" || pattern[at] === "}" || (inside && pattern[at] === ","))) at++;
      const plain = pattern.slice(from, at);
      if (plain) made = made.map((start) => start + plain);
      if (pattern[at] !== "{") return made;
      if (pattern[at - 1] === "$") throw new Unknown();
      const ends = group();
      few(made.length * ends.length);
      made = made.flatMap((start) => ends.map((end) => start + end));
    }
  };
  const group = (): string[] => {
    const from = ++at;
    const found = text(true);
    let single = true;
    for (; pattern[at] === ","; single = false) { at++; found.push(...text(true)); few(found.length); }
    if (pattern[at] !== "}") throw new Unknown();
    const body = pattern.slice(from, at++);
    if (!single) return found;
    // `{1..5}` counts; other braces without a comma are part of the name.
    if (/^(-?\d+|[a-z])\.\.(-?\d+|[a-z])(\.\.-?\d+)?$/i.test(body)) throw new Unknown();
    return found.map((each) => `{${each}}`);
  };
  const all = text(false);
  if (at < pattern.length) throw new Unknown();
  return all;
}

/** The set that begins at `start`, and where it ends. Without an end the bracket is a character like others. */
function readSet(text: string, start: number): { piece: Piece | undefined; end: number } | undefined {
  let at = start + 1;
  const not = text[at] === "!" || text[at] === "^";
  if (not) at++;
  const first = at;
  const ranges: CharacterSet["ranges"] = [];
  const add = (from: string, to = from) => ranges.push([from.charCodeAt(0), to.charCodeAt(0)]);
  for (; at < text.length; at++) {
    const from = text[at] as string;
    if (from === "]" && at > first) {
      const [only] = ranges;
      if (!only) return { piece: undefined, end: at };
      return { piece: !not && ranges.length === 1 && only[0] === only[1] ? only[0] : { not, ranges }, end: at };
    }
    if (from === "[" && text[at + 1] === ":") throw new Unknown();
    if (text[at + 1] !== "-" || at + 2 >= text.length) add(from);
    else if (text[at + 2] === "]") { add(from); add("-"); at++; }
    else { const to = text[at + 2] as string; if (from <= to) add(from, to); at += 2; }
  }
  return undefined;
}

/** One name of a pattern. Undefined when nothing can fit it. */
function readPart(text: string): Part | undefined {
  if (text === "**") return text;
  const pieces: Piece[] = [];
  for (let at = 0; at < text.length; at++) {
    const character = text[at] as string;
    if ("!?+*@".includes(character) && text[at + 1] === "(") throw new Unknown();
    if (character === "*") { if (pieces.at(-1) !== many) pieces.push(many); continue; }
    const set = character === "[" ? readSet(text, at) : undefined;
    if (set) {
      if (set.piece === undefined) return undefined;
      pieces.push(set.piece);
      at = set.end;
    } else pieces.push(character === "?" ? any : character.charCodeAt(0));
  }
  return pieces;
}

const fitsPiece = (code: number, piece: Piece | undefined) =>
  piece === code || piece === any || (typeof piece === "object" && piece.ranges.some(([from, to]) => from <= code && code <= to) !== piece.not);

function fitsName(name: string, pieces: Piece[]): boolean {
  // A hidden name has to be meant: nothing but a dot stands for its first one.
  if (name.startsWith(".") && pieces[0] !== dot) return false;
  if ((name === "." || name === "..") && pieces.some((piece) => piece !== dot)) return false;
  if (!name) return !pieces.length;
  let at = 0;
  let next = 0;
  // Only the last `*` ever takes more, so no pair of character and piece is compared twice.
  let star = -1;
  let taken = 0;
  while (at < name.length) {
    if (pieces[next] === many) { star = next++; taken = at; }
    else if (next < pieces.length && fitsPiece(name.charCodeAt(at), pieces[next])) { at++; next++; }
    else if (star >= 0) { at = ++taken; next = star + 1; }
    else return false;
  }
  while (pieces[next] === many) next++;
  return next === pieces.length;
}

/** The names of a path or pattern, without `.` and empty ones in the middle, and with `a/..` taken out. */
function names(text: string): string[] {
  const all = text.split(/\/+/);
  const kept: string[] = [];
  for (const [index, name] of all.entries()) {
    if (index > 0 && index < all.length - 1 && (name === "." || name === "")) continue;
    const last = kept.at(-1);
    if (name === ".." && last && last !== "." && last !== "..") kept.pop();
    else kept.push(name);
  }
  if (kept.length === 2 && kept[0] === "." && (kept[1] === "." || kept[1] === "")) kept.pop();
  return kept.length ? kept : [""];
}

/** Whether `parts`, without any `**`, fit the names from `from` on. */
const fitsAt = (path: string[], from: number, parts: Piece[][]) => from >= 0 && from + parts.length <= path.length && parts.every((part, index) => fitsName(path[from + index] as string, part));
const hidden = (path: string[], from: number, to = path.length) => path.slice(from, to).some((name) => name.startsWith("."));

function fitsParts(path: string[], parts: Part[]): boolean {
  /** What stands between the `**`. */
  const groups: Piece[][][] = [[]];
  for (const part of parts) if (part === "**") groups.push([]); else groups.at(-1)?.push(part);
  const folder = path.length > 1 && path.at(-1) === "";
  const head = groups.shift() as Piece[][];
  const tail = groups.pop();
  if (!fitsAt(path, 0, head)) return false;
  // `src` also fits `src/`.
  if (!tail) return path.length === head.length || (folder && path.length === head.length + 1);
  let end = path.length - tail.length;
  if (end < head.length) return false;
  if (tail.length && !fitsAt(path, end, tail) && !(folder && --end >= head.length && fitsAt(path, end, tail))) return false;
  let at = head.length;
  // The first place where a group fits is always the best one: what `**` passes over is never hidden.
  for (const group of groups) {
    while (!fitsAt(path, at, group)) if (at + group.length >= end || path[at++]?.startsWith(".")) return false;
    at += group.length;
    if (at > end) return false;
  }
  // `**` at the end stands for at least one name. After a group in the middle, the end may not be hidden either.
  return (tail.length > 0 || at < path.length) && !hidden(path, at, groups.length ? path.length : end);
}

/**
 * Whether a skill's file pattern fits a path, as it stands or below any folder. A skill may come from anyone, and
 * this runs where everybody's requests are answered. So no regular expression is made from the pattern: the work
 * grows only with the length of the path times that of the pattern, and both have a limit. It knows `*`, `**`, `?`,
 * `[abc]`, `[a-z]`, `[!a]` and `{a,b}`. A pattern with anything else, or one that is too long, fits nothing.
 */
export function fitsPattern(path: string, pattern: string): boolean {
  if (path.length > longestPath || pattern.length > longestPattern) return false;
  try {
    const all = alternatives(pattern.replaceAll("\\", "/"));
    if (all.reduce((sum, each) => sum + each.length, 0) > longestTogether) return false;
    const wanted = names(path);
    // Every alternative is read before any is tried, so that one that is not understood always counts.
    const read = all.flatMap((each) => (each ? [each, `**/${each}`] : ["**/"])).map((each) => {
      if (/(^|\/)\.\.(\/|$)/.test(each)) throw new Unknown();
      return names(each).map(readPart);
    });
    return read.some((parts) => parts.every((part) => part !== undefined) && fitsParts(wanted, parts.filter((part, index) => part !== "**" || parts[index - 1] !== "**")));
  } catch (error) {
    if (error instanceof Unknown) return false;
    throw error;
  }
}
