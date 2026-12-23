import ignore, { type Ignore } from "ignore";

/** The rules of one file. Its paths count from the folder the file is in. */
type Rules = { at: string; rules: Ignore };
const below = (at: string, path: string) => (at === "" ? path : path.slice(at.length + 1));
const rulesIn = (text: string): Ignore => ignore({ ignorecase: false }).add(text);
/** As a rule that names this one folder and nothing else. An array is not cut at line ends, which a name can hold. */
const notThis = (folder: string): string[] => [`!/${folder.replace(/[\\*?[\]!# ]/g, "\\$&")}/`];

/** What git leaves out in one folder of a workspace, by the ignore files there and above it. Made on the way down, because nothing in a folder that is left out counts. */
export class IgnoreRules {
  /** The nearest first: it has the last word. */
  readonly #sets: readonly Rules[];
  private constructor(sets: readonly Rules[]) { this.#sets = sets; }

  static readonly none = new IgnoreRules([]);
  /** For the top folder. `exclude` is what the repository's own list says, which has the least to say. */
  static top(exclude: string | undefined, text: string | undefined): IgnoreRules {
    return new IgnoreRules([text, exclude].flatMap((each) => (each === undefined ? [] : [{ at: "", rules: rulesIn(each) }])));
  }
  /** For a path of this folder. */
  ignores(path: string, isFolder: boolean): boolean {
    for (const { at, rules } of this.#sets) {
      const { ignored, unignored } = rules.test(below(at, path) + (isFolder ? "/" : ""));
      if (ignored || unignored) return ignored;
    }
    return false;
  }
  /** For what is in a folder that is not left out. `text` is its ignore file. */
  enter(folder: string, text: string | undefined): IgnoreRules {
    // Where a nearer file takes a folder back, the library would still leave out all that is in it because of the farther one. Git does not.
    const sets = this.#sets.map(({ at, rules }) => ({ at, rules: rules.test(`${below(at, folder)}/`).ignored ? ignore({ ignorecase: false }).add(rules).add(notThis(below(at, folder))) : rules }));
    return new IgnoreRules(text === undefined ? sets : [{ at: folder, rules: rulesIn(text) }, ...sets]);
  }
}
