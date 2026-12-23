import { posix } from "node:path";
import { ownRepository } from "../workspace/git/native.ts";

/**
 * What one program may be given. Everything that is not named here is not known to be harmless, so it asks: an option that writes, starts a program,
 * takes names from a file, follows links or never ends is left out, and so is one that nobody looked at.
 */
type Allowed = {
  /** Letters that stand alone, and may be joined. */
  flags?: string;
  /** Letters that need a value: the rest of the word, or the next word. A letter that needs none must not stand here, because what follows it is not looked at. */
  values?: string;
  /** Whole words. One that ends with `=` goes on with a value. A shortened one is not found here, though the program would take it. */
  words?: string;
  /** Other options. */
  also?: RegExp;
  /** The first name is a pattern and no file, unless one of these options is there. */
  patternUnless?: readonly string[];
  mostNames?: number;
  notNamed?: RegExp;
};
type Known = Omit<Allowed, "words"> & { words: ReadonlySet<string> };

const count = /^-\d+$/;
const diffWords = "--patch --no-patch --stat --stat= --shortstat --numstat --compact-summary --summary --name-only --name-status --raw --color --color= --no-color --word-diff --word-diff= --unified= --function-context --ignore-all-space --ignore-space-change --ignore-space-at-eol --ignore-blank-lines --minimal --patience --histogram --diff-filter= --find-renames --find-copies --no-renames --abbrev --abbrev= --full-index --no-ext-diff --no-textconv --check --text --pickaxe-regex --relative";
const logWords = `${diffWords} --oneline --graph --decorate --decorate= --no-decorate --all --branches --tags --remotes --since= --until= --after= --before= --author= --committer= --grep= --all-match --invert-grep --regexp-ignore-case --format= --pretty --pretty= --date= --max-count= --skip= --reverse --merges --no-merges --first-parent --follow --abbrev-commit --topo-order --date-order --left-right`;
const gitDigits = /^-(\d+|U\d+|[MC]\d+%?)$/;

const known = (programs: Record<string, Allowed>): ReadonlyMap<string, Known> => new Map(Object.entries(programs).map(([name, { words = "", ...rest }]) => [name, { ...rest, words: new Set(words.split(" ").filter(Boolean)) }]));
const programs = known({
  ls: { flags: "aAlhrRtSX1dFpisknNgoGmCxUcuBQqv", words: "--all --almost-all --human-readable --recursive --reverse --size --directory --classify --inode --full-time --group-directories-first --color --color= --sort= --time= --time-style=" },
  cat: { flags: "AbeEnstTuv", words: "--number --number-nonblank --show-all --show-ends --show-tabs --show-nonprinting --squeeze-blank" },
  head: { flags: "qv", values: "nc", also: count, words: "--lines= --bytes= --quiet --verbose" },
  // An old way to write options begins with a plus.
  tail: { flags: "qv", values: "nc", also: count, notNamed: /^\+/, words: "--lines= --bytes= --quiet --verbose" },
  wc: { flags: "cmlLw", words: "--bytes --chars --lines --words --max-line-length" },
  grep: { flags: "EFGPivwxclLnHhoqsraI", values: "ABCem", also: count, patternUnless: ["-e"], words: "--extended-regexp --fixed-strings --perl-regexp --ignore-case --invert-match --word-regexp --line-regexp --count --files-with-matches --files-without-match --line-number --with-filename --no-filename --only-matching --quiet --no-messages --recursive --text --include= --exclude= --exclude-dir= --color --color= --max-count= --after-context= --before-context= --context=" },
  rg: { flags: "isSFwxvclnNHIoUuaPp", values: "ABCegtTmMr", patternUnless: ["-e", "--files"], words: "--files --hidden --no-ignore --glob= --iglob= --type= --type-not= --ignore-case --smart-case --case-sensitive --fixed-strings --word-regexp --line-regexp --invert-match --count --count-matches --files-with-matches --files-without-match --line-number --no-line-number --with-filename --no-filename --heading --no-heading --only-matching --multiline --multiline-dotall --pcre2 --text --max-count= --max-depth= --max-columns= --max-columns-preview --after-context= --before-context= --context= --color= --sort= --sortr= --stats --json --trim --column --no-messages" },
  sort: { flags: "bdfgiMhnRrVuszcCm", values: "kt", words: "--reverse --numeric-sort --general-numeric-sort --human-numeric-sort --version-sort --month-sort --ignore-case --ignore-leading-blanks --dictionary-order --unique --stable --key= --field-separator= --zero-terminated --check" },
  // The second name would be written to.
  uniq: { flags: "cdDuiz", values: "fsw", mostNames: 1, words: "--count --repeated --unique --ignore-case --skip-fields= --skip-chars= --check-chars= --zero-terminated" },
  cut: { flags: "snz", values: "bcdf", words: "--bytes= --characters= --fields= --delimiter= --output-delimiter= --complement --only-delimited --zero-terminated" },
  diff: { flags: "uqrNabBwiEZsycenptT", values: "UCWxIFL", words: "--unified --unified= --context --context= --brief --recursive --new-file --text --ignore-all-space --ignore-space-change --ignore-blank-lines --ignore-case --ignore-trailing-space --side-by-side --width= --exclude= --label= --color --color= --report-identical-files --minimal --strip-trailing-cr" },
  stat: { flags: "ft", values: "c", words: "--file-system --terse --format= --printf=" },
  file: { flags: "bihkN", words: "--brief --mime --mime-type --mime-encoding --keep-going --no-pad" },
  pwd: { flags: "LP" },
});
/** Without `--ext-diff`, `--textconv`, `--show-signature` and their like, which start programs, and without those that go into another repository. */
const gitWords = known({
  status: { flags: "sbuvz", words: "-uno -unormal -uall --short --branch --porcelain --porcelain= --long --verbose --ignored --ignored= --untracked-files --untracked-files= --show-stash --ahead-behind --no-ahead-behind --no-renames" },
  diff: { flags: "puswbzaRWMC", values: "SG", also: gitDigits, words: `${diffWords} --cached --staged --merge-base --exit-code --quiet` },
  log: { flags: "puswbzaRWMCcmiEF", values: "nSG", also: gitDigits, words: logWords },
  show: { flags: "puswbzaRWMCcmiEF", values: "nSG", also: gitDigits, words: logWords },
});
/** Has git check a signature, for which it starts another program. */
const signature = /%[-+ ]?G/;

/** The folders that the assistant's own `read` reaches. */
const folders = ["/workspace", "/attachments", "/spill", "/received", "/skills", "/tmp"];
const isInside = (name: string) => { const path = posix.resolve("/workspace", name); return folders.some((folder) => path === folder || path.startsWith(`${folder}/`)); };

const longest = 2000;
/** `plain`: written without quotes. */
type Word = { text: string; plain: boolean };
/**
 * The words of each program of a pipe, as bash takes them apart, or undefined for a line in which the shell would do anything else than hand them over.
 * A `#` is among the signs that nobody may use: to the shell the rest is a comment, and the quotes in it begin and end nothing.
 */
function pipeOf(command: string): Word[][] | undefined {
  if (command.length > longest) return undefined;
  let words: Word[] = [];
  const parts = [words];
  let word: Word | undefined;
  let quote = "";
  for (const character of command) {
    if (character === "\n" ? quote !== "'" : character !== " " && /[\p{C}\p{Z}]/u.test(character)) return undefined;
    if (quote !== "'" && /[;&<>`$(){}\\]/.test(character)) return undefined;
    if (!quote) {
      if (/[*?[\]~#]/.test(character)) return undefined;
      if (character === " " || character === "|") {
        word = undefined;
        if (character === "|") parts.push((words = []));
        continue;
      }
      if (!word) words.push((word = { text: "", plain: true }));
      if (character !== "'" && character !== '"') { word.text += character; continue; }
      word.plain = false;
      quote = character;
    } else if (character === quote) quote = "";
    else if (word) word.text += character;
  }
  return quote ? undefined : parts;
}

function isHarmless(given: readonly string[], allowed: Known): boolean {
  const names: string[] = [];
  const options = new Set<string>();
  for (let at = 0; at < given.length; at++) {
    const word = given[at] as string;
    // Whatever is a name behind `--` is still refused when it looks like an option, should the program take the `--` for something else.
    if (word === "--") { const rest = given.slice(at + 1); if (rest.some((name) => name.startsWith("-"))) return false; names.push(...rest); break; }
    if (word === "-" || !word.startsWith("-")) { names.push(word); continue; }
    const equals = word.indexOf("=");
    if (allowed.also?.test(word)) continue;
    if (allowed.words.has(equals < 0 ? word : word.slice(0, equals + 1))) { options.add(word); continue; }
    if (word.startsWith("--")) return false;
    for (const [index, letter] of [...word.slice(1)].entries()) {
      if (allowed.flags?.includes(letter)) continue;
      if (!allowed.values?.includes(letter)) return false;
      options.add(`-${letter}`);
      if (index < word.length - 2) break;
      const value = given[++at];
      if (value === undefined || (value.startsWith("-") && !count.test(value))) return false;
    }
  }
  if (names.length > (allowed.mostNames ?? Infinity)) return false;
  const files = allowed.patternUnless && !allowed.patternUnless.some((option) => options.has(option)) ? names.slice(1) : names;
  return files.every((name) => isInside(name) && !allowed.notNamed?.test(name));
}

/**
 * Whether a command does nothing but look at files, so that it needs no more of a question than `read` does. Says no whenever it is not sure.
 * `git`: whether git may be used, which takes programs to start from the config of the repository; run it with `asLook`.
 * It answers for the text alone. What a link in the folder leads to is kept away by the sandbox, as for every command.
 */
export function looksOnly(command: string, options: { git: boolean }): boolean {
  const parts = pipeOf(command);
  return parts !== undefined && parts.every(([program, ...rest]) => {
    if (!program?.plain) return false;
    let allowed = programs.get(program.text);
    if (program.text === "git") {
      const word = options.git ? rest.shift() : undefined;
      allowed = word?.plain ? gitWords.get(word.text) : undefined;
      if (rest.some(({ text }) => signature.test(text))) return false;
    }
    return allowed !== undefined && isHarmless(rest.map(({ text }) => text), allowed);
  });
}

/**
 * How a command that only looks is run. Its home is `/tmp`, where a model can write a config for git, and a file in the repository can point git at another
 * place for its own. Into a repository inside this one git does not go at all, because that one has a config too.
 */
export function asLook(command: string): { command: string; environment: Record<string, string> } {
  if (!command.includes("git")) return { command, environment: {} };
  return {
    command: `git() { command git "$1" --ignore-submodules=dirty "\${@:2}"; }; ${command}`,
    environment: {
      ...ownRepository, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1",
      GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null", GIT_CONFIG_KEY_1: "core.fsmonitor", GIT_CONFIG_VALUE_1: "false",
    },
  };
}
