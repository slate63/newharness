import ignorer from "ignore";
import { above, below, type GitFiles } from "./git-files.ts";

const ignore = ignorer.default;
type Read = (path: string) => string | undefined;
type Ignore = ReturnType<typeof ignore>;

/** What `.gitignore` files and `.git/info/exclude` leave out. */
export class Ignored {
  readonly #files: GitFiles;
  readonly #lists = new Map<string, Ignore | undefined>();
  constructor(files: GitFiles) { this.#files = files; }
  #list(path: string): Ignore | undefined {
    if (!this.#lists.has(path)) { const text = this.#files.readText(path); this.#lists.set(path, text === undefined ? undefined : ignore().add(text)); }
    return this.#lists.get(path);
  }
  /** The nearest list that says something about it decides. Whether a folder above it is ignored is for the caller to know. */
  has(path: string, isFolder: boolean): boolean {
    const name = isFolder ? `${path}/` : path;
    for (let folder = above(path); ; folder = above(folder)) {
      const said = this.#list(below(folder, ".gitignore"))?.test(folder ? name.slice(folder.length + 1) : name);
      if (said?.ignored) return true;
      if (said?.unignored) return false;
      if (!folder) return this.#list(".git/info/exclude")?.test(name).ignored ?? false;
    }
  }
}

type Rule = { matches: (path: string) => boolean; set: [name: string, value: string | boolean][] };
const known = new Set(["text", "eol", "diff", "crlf"]);
function rulesIn(text: string): Rule[] {
  return text.split(/\r?\n/).flatMap((line): Rule[] => {
    const [pattern = "", ...words] = line.trim().split(/\s+/);
    if (!pattern || /^[#!["]/.test(pattern)) return [];
    const set = words.flatMap((word): Rule["set"] => {
      if (word === "binary") return [["text", false], ["diff", false]];
      const [, sign, name = "", , value] = /^([-!]?)([^=]+)(=(.*))?$/.exec(word) ?? [];
      return known.has(name) ? [[name === "crlf" ? "text" : name, sign === "-" ? false : value ?? true]] : [];
    });
    if (!set.length) return [];
    const list = ignore().add(pattern);
    return [{ set, matches: (path) => list.ignores(path) }];
  });
}
const isCrlf = (bytes: Uint8Array, at: number) => bytes[at] === 13 && bytes[at + 1] === 10;
const hasCrlf = (bytes: Uint8Array): boolean => { for (let at = bytes.indexOf(13); at >= 0; at = bytes.indexOf(13, at + 1)) if (bytes[at + 1] === 10) return true; return false; };
/** Git's own guess for `text=auto`: a zero byte or a return without a new line makes it no text. */
const isText = (bytes: Uint8Array): boolean => { if (bytes.includes(0)) return false; for (let at = bytes.indexOf(13); at >= 0; at = bytes.indexOf(13, at + 1)) if (bytes[at + 1] !== 10) return false; return true; };

/** What `.gitattributes` and the config say about the ends of lines, and what is never shown as text. */
export class Attributes {
  readonly #read: Read;
  readonly #auto: string | boolean | undefined;
  readonly #rules = new Map<string, Rule[]>();
  /** `auto`: the setting `core.autocrlf`. */
  constructor(read: Read, auto: string | boolean | undefined) { this.#read = read; this.#auto = auto; }
  #in(path: string): Rule[] {
    let rules = this.#rules.get(path);
    if (!rules) this.#rules.set(path, rules = rulesIn(this.#read(path) ?? ""));
    return rules;
  }
  #of(path: string): Map<string, string | boolean> {
    const found = new Map<string, string | boolean>();
    const steps = path.split("/");
    steps.forEach((_, index) => {
      const folder = steps.slice(0, index).join("/");
      for (const { matches, set } of this.#in(below(folder, ".gitattributes"))) if (matches(steps.slice(index).join("/"))) for (const [name, value] of set) found.set(name, value);
    });
    return found;
  }
  isShown(path: string): boolean { return this.#of(path).get("diff") !== false; }
  #kindOf(path: string): { kind: "text" | "auto" | "as it is"; returns: boolean } {
    const found = this.#of(path);
    const [text, eol] = [found.get("text"), found.get("eol")];
    if (text === false) return { kind: "as it is", returns: false };
    const kind = text === "auto" ? "auto" : text !== undefined || eol !== undefined ? "text" : this.#auto === true || this.#auto === "input" ? "auto" : "as it is";
    return { kind, returns: eol === "crlf" || (eol === undefined && (this.#auto === true)) };
  }
  /** A file as git keeps it. `before`: what git keeps for it now, asked for only when it matters. */
  kept(path: string, bytes: Uint8Array, before: () => Uint8Array | undefined): Uint8Array {
    if (!hasCrlf(bytes)) return bytes;
    const { kind } = this.#kindOf(path);
    if (kind === "as it is" || (kind === "auto" && (!isText(bytes) || hasCrlf(before() ?? new Uint8Array())))) return bytes;
    return bytes.filter((_, at) => !isCrlf(bytes, at));
  }
  /** What git keeps, as a file. */
  shown(path: string, bytes: Uint8Array): Uint8Array {
    if (!bytes.includes(10)) return bytes;
    const { kind, returns } = this.#kindOf(path);
    if (!returns || kind === "as it is" || bytes.includes(13) || (kind === "auto" && !isText(bytes))) return bytes;
    const whole = new Uint8Array(bytes.length + bytes.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0));
    let to = 0;
    for (const byte of bytes) { if (byte === 10) whole[to++] = 13; whole[to++] = byte; }
    return whole;
  }
}
