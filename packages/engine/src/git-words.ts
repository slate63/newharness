/** The commands of git that the built-in shell knows, on what the server's own git can do. They read and write files like any command, and never talk to a git host. */
import { type GitResult, gitSays, isBranchName } from "@newharness/protocol/engine";
import type { Change, Repository } from "./git.ts";
import { quoted, subjectOf } from "./git.ts";
import { bytesOf, Refusal, textOf, waysTo } from "./git-files.ts";
import { isRepository } from "./git-index.ts";
import { bytesOfLetters, type Commit, letters } from "./git-objects.ts";

const forms = {
  status: "status [-s]", diff: "diff [--staged] [--stat] [<commit>] [-- <paths>]", log: "log [-n <n>] [--oneline]", show: "show [--stat] <commit>[:<path>]", add: "add <paths>|-A", commit: "commit -m <text> [-a]",
  branch: "branch [<name>]", switch: "switch [-c] <name>", restore: "restore [--staged] <paths>",
} as const;
type Word = keyof typeof forms;
const knowsOnly = `The built-in git knows only: ${Object.keys(forms).join(", ")}. Fetch, pull and push are buttons for the user.`;
/** Other ways to write the same option. */
const same: Record<string, string> = { "--short": "-s", "--cached": "--staged", "--all": "-A", "--message": "-m", "--create": "-c", "--max-count": "-n" };
const options: Record<Word, { flags?: readonly string[]; values?: readonly string[] }> = {
  status: { flags: ["-s"] }, diff: { flags: ["--staged", "--stat"] }, log: { flags: ["--oneline"], values: ["-n"] }, show: { flags: ["--stat"] }, add: { flags: ["-A"] }, commit: { flags: ["-a"], values: ["-m"] },
  branch: {}, switch: { flags: ["-c"] }, restore: { flags: ["--staged"] },
};
/** The same as in the command sandbox. */
const assistant = { name: "Assistant", email: "assistant@localhost" };
const [mostCommits, largestShown] = [1000, 30 * 1024 * 1024];

type Given = { word: Word; has: (flag: string) => boolean; values: string[]; rest: string[]; /** What follows `--`. */ paths: string[] };
/** Refuses anything that is not understood, before a file is looked at. */
export function needKnown(args: readonly string[]): Given {
  const [word, ...given] = args[0] === "--no-pager" ? args.slice(1) : args;
  if (word === undefined || !Object.hasOwn(forms, word)) throw new Refusal("invalid", knowsOnly);
  const its = word as Word;
  const { flags = [], values: valued = [] } = options[its];
  const wrong = () => new Refusal("invalid", `The built-in git understands only: git ${forms[its]}`);
  const end = given.includes("--") ? given.indexOf("--") : given.length;
  const found = new Set<string>();
  const [values, rest]: [string[], string[]] = [[], []];
  const queue = given.slice(0, end);
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (!next.startsWith("-") || next === "-") { rest.push(next); continue; }
    const [, long, value] = /^(--[^=]+)(?:=(.*))?$/s.exec(next) ?? [];
    const name = same[long ?? next] ?? long ?? next.slice(0, 2);
    const left = long ? value : next.slice(2) || undefined;
    if (its === "log" && /^-\d+$/.test(next)) values.push(next.slice(1));
    else if (valued.includes(name)) { const its = left ?? queue.shift(); if (its === undefined) throw wrong(); values.push(its); }
    else if (!flags.includes(name) || (long && value !== undefined)) throw wrong();
    else { found.add(name); if (left !== undefined) queue.unshift(`-${left}`); }
  }
  const paths = given.slice(end + 1);
  const [least, most] = { status: [0, 0], diff: [0, Infinity], log: [0, 0], show: [0, 1], add: [found.has("-A") ? 0 : 1, Infinity], commit: [0, 0], branch: [0, 1], switch: [1, 1], restore: [1, Infinity] }[its] as [number, number];
  if (["add", "restore"].includes(its)) rest.push(...paths.splice(0));
  if (rest.length < least || rest.length > most || (paths.length && its !== "diff") || (its === "commit" && !values.length) || (its === "log" && values.some((each) => !/^\d{1,9}$/.test(each)))) throw wrong();
  return { word: its, has: (flag) => found.has(flag), values, rest, paths };
}

type Changes = readonly Change[];
const counted = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** The last line of `--stat`. */
function summary(changes: Changes): string {
  const [added, removed] = [changes.reduce((sum, each) => sum + each.added, 0), changes.reduce((sum, each) => sum + each.removed, 0)];
  return ` ${[`${counted(changes.length, "file")} changed`, ...(added || !removed ? [`${counted(added, "insertion")}(+)`] : []), ...(removed || !added ? [`${counted(removed, "deletion")}(-)`] : [])].join(", ")}\n`;
}
const named = (path: string) => textOf(bytesOfLetters(quoted(path)));
function stat(changes: Changes): string {
  if (!changes.length) return "";
  const names = changes.map(({ path }) => named(path));
  const width = Math.max(...names.map((name) => name.length));
  const most = Math.max(...changes.map(({ added, removed }) => added + removed));
  const digits = Math.max(String(most).length, changes.some(({ binary }) => binary) ? 3 : 0);
  const room = Math.max(10, 80 - 6 - width - digits);
  const long = (count: number) => (most <= room || !count ? count : 1 + Math.floor((count * (room - 1)) / most));
  return changes.map(({ added, removed, binary }, at) => ` ${(names[at] as string).padEnd(width)} | ${binary ? "Bin" : `${String(added + removed).padStart(digits)}${added + removed ? " " : ""}${"+".repeat(long(added))}${"-".repeat(long(removed))}`}\n`).join("") + summary(changes);
}
function patches(changes: Changes): string {
  return changes.map(({ path, status, binary, diff, head }) => {
    const short = (text: string) => text.replace(/^index ([0-9a-f]{7})[0-9a-f]*\.\.([0-9a-f]{7})[0-9a-f]*/m, "index $1..$2");
    if (diff) return `${short(diff)}${diff.endsWith("\n") ? "" : "\n[This file's changes are too long to be shown whole.]\n"}`;
    const [a, b] = [named(`a/${path}`), named(`b/${path}`)];
    // Without a line for its content, only its mode has changed.
    const what = !binary ? "[There are too many changes to show this one.]\n" : /^index /m.test(head) ? `Binary files ${status === "added" ? "/dev/null" : a} and ${status === "deleted" ? "/dev/null" : b} differ\n` : "";
    return textOf(bytesOfLetters(short(head))) + what;
  }).join("");
}
const [days, months] = ["Sun Mon Tue Wed Thu Fri Sat", "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec"].map((names) => names.split(" ")) as [string[], string[]];
function headOf(id: string, { author: name, email, at, zone, message, parents }: Commit): string {
  const minutes = (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3)));
  const when = new Date((at + minutes * 60) * 1000);
  const merge = parents.length > 1 ? `Merge: ${parents.map((parent) => parent.slice(0, 7)).join(" ")}\n` : "";
  const text = message.replace(/^\s*\n/, "").trimEnd().split("\n").map((line) => `    ${line}\n`).join("");
  return `commit ${id}\n${merge}Author: ${name} <${email}>\nDate:   ${days[when.getUTCDay()]} ${months[when.getUTCMonth()]} ${when.getUTCDate()} ${when.toISOString().slice(11, 19)} ${when.getUTCFullYear()} ${zone}\n\n${text}`;
}

/** Without empty steps, "." and "..". */
function resolved(path: string): string {
  const steps: string[] = [];
  for (const step of path.split("/")) if (step === "..") steps.pop(); else if (step && step !== ".") steps.push(step);
  return `/${steps.join("/")}`;
}
/** The way from one folder to a path, both from the same place. */
function from(folder: string, path: string): string {
  const [here, there] = [folder.split("/").filter(Boolean), path.split("/")];
  let shared = 0;
  while (shared < here.length && shared < there.length - 1 && here[shared] === there[shared]) shared++;
  return "../".repeat(here.length - shared) + there.slice(shared).join("/") || "./";
}

class Words {
  readonly #its: Repository;
  /** The folder that the command stands in, from the repository's. */
  readonly #folder: string;
  readonly #given: Given;
  readonly #author: { name: string; email: string };
  constructor(repository: Repository, folder: string, given: Given, author = assistant) { this.#its = repository; this.#folder = folder; this.#given = given; this.#author = author; }

  /** From the folder of the repository. "" is all of it. */
  #path(given: string): string {
    const { root } = this.#its.files;
    const whole = resolved(given.startsWith("/") ? given : `${root}/${this.#folder}/${given}`);
    if (whole !== root && !whole.startsWith(`${root}/`)) throw new Refusal("invalid", `fatal: '${given}' is outside the repository.`);
    return whole.slice(root.length + 1);
  }
  /** As seen from where the command stands. */
  #shown(path: string): string { return named(from(this.#folder, path)); }
  /** Which of these are meant. `missing` says what to do about one that means nothing. */
  #meant(given: readonly string[], all: Iterable<string>, missing: (path: string, given: string) => void = () => undefined): string[] {
    const known = [...new Set(all)];
    const found = new Set<string>();
    for (const each of given) {
      const path = this.#path(each);
      const its = known.filter((one) => path === "" || one === path || one.startsWith(`${path}/`));
      if (!its.length) missing(path, each);
      for (const one of its) found.add(one);
    }
    return [...found];
  }
  /** Writes what is there already, so that whoever may not write there hears it before anything has changed. */
  #needWritable(): void { const { files } = this.#its; const head = files.read(".git/HEAD"); if (head) files.write(".git/HEAD", head); }
  #needNothingUnfinished(): void {
    if (["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].some((name) => this.#its.files.stat(`.git/${name}`))) throw new Refusal("conflict", "Git is in the middle of a merge or a rebase here. Finish that first.");
  }
  async #branch(): Promise<string> { const { objects } = this.#its; return objects.head?.replace(/^refs\/heads\//, "") ?? `HEAD detached at ${(await objects.commitOf("HEAD"))?.slice(0, 7) ?? "nothing"}`; }

  async status(short = this.#given.has("-s")): Promise<string> {
    const seen = this.#its.look();
    const changed = await this.#its.letters(seen);
    const folders = new Set(this.#its.entries.flatMap(({ path }) => waysTo(path)));
    // A folder that is new as a whole is named once.
    const fresh = [...new Set(seen.fresh.map((path) => { const whole = waysTo(path).find((folder) => !folders.has(folder)); return whole === undefined ? path : `${whole}/`; }))];
    if (short) return [...changed.map(({ path, staged, now }) => `${staged}${now} ${spaced(this.#shown(path))}\n`), ...fresh.map((path) => `?? ${spaced(this.#shown(path))}\n`)].join("");
    const parts: string[] = [];
    const words: Record<string, string> = { A: "new file:   ", M: "modified:   ", D: "deleted:    " };
    const list = (title: string, hints: string[], lines: string[]) => { if (lines.length) parts.push([title, ...hints.map((hint) => `  (${hint})`), ...lines.map((line) => `\t${line}`)].join("\n")); };
    const conflicts = changed.filter(({ staged }) => staged === "U");
    const of = (which: "staged" | "now") => changed.filter((each) => each[which] !== " " && each.staged !== "U").map((each) => `${words[each[which]]}${this.#shown(each.path)}`);
    const [forward, left] = [of("staged"), of("now")];
    list("Changes to be committed:", ['use "git restore --staged <file>..." to unstage'], forward);
    list("Unmerged paths:", ['use "git add <file>..." to mark resolution'], conflicts.map(({ path }) => `both modified:   ${this.#shown(path)}`));
    list("Changes not staged for commit:", ['use "git add <file>..." to update what will be committed', 'use "git restore <file>..." to discard changes in working directory'], left);
    list("Untracked files:", ['use "git add <file>..." to include in what will be committed'], fresh.map((path) => this.#shown(path)));
    const { objects } = this.#its;
    const isFirst = !(await objects.commitOf("HEAD"));
    const last = forward.length ? "" : left.length || conflicts.length ? 'no changes added to commit (use "git add" and/or "git commit -a")' : fresh.length ? 'nothing added to commit but untracked files present (use "git add" to track)' : isFirst ? 'nothing to commit (create/copy files and use "git add" to track)' : "nothing to commit, working tree clean";
    return `${objects.head ? "On branch " : ""}${await this.#branch()}\n${isFirst ? "\nNo commits yet\n\n" : ""}${parts.join("\n\n")}${parts.length ? "\n" : ""}${last && parts.length ? "\n" : ""}${last && `${last}\n`}`;
  }

  async diff(): Promise<string> {
    const { has, rest, paths } = this.#given;
    const [first, ...others] = rest;
    const commit = first === undefined ? undefined : await this.#its.objects.commitOf(first);
    // Without `--`, what is no commit has to be a file that is there or that git knows.
    const plain = commit ? others : rest;
    const all = new Set([...this.#its.entries.map(({ path }) => path)]);
    this.#meant(plain, all, (path, given) => { if (!this.#its.files.stat(path)) throw new Refusal("not-found", `fatal: '${given}' is neither a commit nor a file here.`); });
    const { objects } = this.#its;
    const forward = this.#its.forward;
    const before = commit || has("--staged") ? await objects.treeOf(commit ?? await objects.commitOf("HEAD")) : forward;
    const now = has("--staged") ? undefined : await this.#its.folder(false);
    const after = now?.tree ?? forward;
    const chosen = [...plain, ...paths];
    if (chosen.length) {
      const meant = new Set(this.#meant(chosen, [...before.keys(), ...after.keys()]));
      for (const tree of [before, after]) for (const path of tree.keys()) if (!meant.has(path)) tree.delete(path);
    }
    const changes = await this.#its.changes(before, after, now?.fresh);
    return has("--stat") ? stat(changes) : patches(changes);
  }

  async log(): Promise<string> {
    const { has, values } = this.#given;
    const wanted = values.length ? Number(values.at(-1)) : undefined;
    const most = Math.min(wanted ?? mostCommits, mostCommits);
    if (!(await this.#its.objects.commitOf("HEAD"))) throw new Refusal("not-found", "fatal: there are no commits yet");
    const lines: string[] = [];
    let isMore = false;
    for await (const { id, commit } of this.#its.history()) {
      if (lines.length === most) { isMore = true; break; }
      lines.push(has("--oneline") ? `${id.slice(0, 7)} ${subjectOf(commit.message)}\n` : headOf(id, commit));
    }
    return lines.join(has("--oneline") ? "" : "\n") + (isMore && (wanted ?? Infinity) > most ? `[Only the newest ${mostCommits} commits are listed.]\n` : "");
  }

  async show(): Promise<string | Uint8Array> {
    const [what = "HEAD"] = this.#given.rest;
    const { objects } = this.#its;
    const at = what.indexOf(":");
    const id = await this.#its.needCommit(at < 0 ? what : what.slice(0, at) || "HEAD");
    const tree = await objects.treeOf(id);
    if (at < 0) {
      const commit = await objects.commit(id);
      // What a merge brought is in the commits that it joined.
      const changes = commit.parents.length > 1 ? [] : await this.#its.changes(await objects.treeOf(commit.parents[0]), tree);
      return headOf(id, commit) + (changes.length ? `\n${this.#given.has("--stat") ? stat(changes) : patches(changes)}` : "");
    }
    const given = what.slice(at + 1);
    // As git has it: from the top of the repository, unless it begins with a dot.
    const path = /^\.\.?(\/|$)/.test(given) ? this.#path(given) : given.replace(/\/$/, "");
    const entry = tree.get(path);
    if (!entry) throw new Refusal("not-found", [...tree.keys()].some((each) => path === "" || each.startsWith(`${path}/`)) ? `${path || "That"} is a folder in that commit. Name a file.` : `fatal: path '${given}' does not exist in '${what.slice(0, at) || "HEAD"}'`);
    if (entry.mode === isRepository) throw new Refusal("unavailable", `${path} is a repository of its own.`);
    const bytes = await objects.blob(entry.oid);
    if (bytes.length > largestShown) throw new Refusal("unavailable", `${path} is larger than ${largestShown / 1024 / 1024} MB, which is too much for the built-in git to show.`);
    return bytes;
  }

  async add(): Promise<string> {
    const { files, entries } = this.#its;
    const seen = this.#its.look();
    const changed = (await this.#its.letters(seen)).filter(({ now }) => now !== " ").map(({ path }) => path);
    const could = new Set([...changed, ...seen.fresh]);
    const asked = this.#given.rest.length ? this.#given.rest : [this.#its.files.root];
    const ignored: string[] = [];
    const meant = this.#meant(asked, [...entries.map(({ path }) => path), ...could], (path, given) => {
      const stat = path === "" ? undefined : files.stat(path);
      if (path !== "" && !stat) throw new Refusal("not-found", `fatal: pathspec '${given}' did not match any files`);
      if (path !== "" && stat?.kind === "folder" && [path, ...waysTo(path)].some((folder) => files.list(folder)?.has(".git"))) throw new Refusal("unavailable", `${given} is a repository of its own, which the built-in git does not add.`);
      if (path !== "" && this.#its.ignores(path)) ignored.push(given);
    });
    if (ignored.length) throw new Refusal("unavailable", `The following paths are ignored by one of your .gitignore files:\n${ignored.join("\n")}`);
    const chosen = meant.filter((path) => could.has(path));
    this.#needWritable();
    if (chosen.length) await this.#its.stage(chosen);
    return "";
  }

  async commit(): Promise<string | { exitCode: number; text: string }> {
    const { has, values } = this.#given;
    const message = values.join("\n\n");
    if (!message.trim()) throw new Refusal("invalid", "Aborting commit due to empty commit message.");
    this.#needNothingUnfinished();
    this.#needWritable();
    if (has("-a")) {
      const changed = (await this.#its.letters(this.#its.look())).filter(({ now }) => now !== " ").map(({ path }) => path);
      if (changed.length) await this.#its.stage(changed);
    }
    if (this.#its.entries.some(({ stage }) => stage)) throw new Refusal("conflict", "Some files are still in conflict. Resolve them, then add them.");
    const { objects, forward } = this.#its;
    const parent = await objects.commitOf("HEAD");
    const before = await objects.treeOf(parent);
    const changes = await this.#its.changes(before, forward);
    if (!changes.length) return { exitCode: 1, text: await this.status(false) };
    const id = await this.#its.record(forward, message, this.#author);
    const made = changes.flatMap(({ path, status }) => (status === "modified" ? [] : [` ${status === "added" ? "create" : "delete"} mode ${(status === "added" ? forward : before).get(path)?.mode.toString(8)} ${named(path)}\n`]));
    return `[${objects.head ? await this.#branch() : "detached HEAD"}${parent ? "" : " (root-commit)"} ${id.slice(0, 7)}] ${subjectOf(message)}\n${summary(changes)}${made.join("")}`;
  }

  async branch(): Promise<string> {
    const { objects } = this.#its;
    const [name] = this.#given.rest;
    const start = await objects.commitOf("HEAD");
    if (name === undefined) {
      const here = objects.head;
      return [...(here ? [] : [`* (${await this.#branch()})\n`]), ...[...objects.refs("refs/heads").keys()].map((ref) => `${ref === here ? "*" : " "} ${ref.slice("refs/heads/".length)}\n`)].join("");
    }
    if (!isBranchName(name)) throw new Refusal("invalid", `fatal: '${name}' is not a valid branch name`);
    if (!start) throw new Refusal("not-found", "There are no commits yet, so there is nothing a branch could begin at.");
    if (objects.ref(`refs/heads/${name}`)) throw new Refusal("conflict", gitSays.taken(name));
    const blocked = objects.blocking(`refs/heads/${name}`);
    if (blocked) throw new Refusal("unavailable", `fatal: cannot lock ref 'refs/heads/${name}': '${blocked}' exists`);
    this.#needWritable();
    objects.setRef(`refs/heads/${name}`, start, "branch: Created from HEAD");
    return "";
  }

  async switch(): Promise<string> {
    const [name = ""] = this.#given.rest;
    const make = this.#given.has("-c");
    if (!isBranchName(name)) throw new Refusal("invalid", `fatal: '${name}' is not a valid branch name`);
    if (!make && this.#its.objects.head === `refs/heads/${name}`) return `Already on '${name}'\n`;
    this.#needNothingUnfinished();
    // The files change before the branch does.
    this.#needWritable();
    await this.#its.switchTo(name, make);
    return `Switched to ${make ? "a new " : ""}branch '${name}'\n`;
  }

  async restore(): Promise<string> {
    const { rest, has } = this.#given;
    const last = has("--staged") ? await this.#its.objects.treeOf(await this.#its.objects.commitOf("HEAD")) : undefined;
    const paths = this.#meant(rest, [...this.#its.forward.keys(), ...(last?.keys() ?? [])], (_path, given) => { throw new Refusal("not-found", `error: pathspec '${given}' did not match any file(s) known to git`); });
    if (last) { await this.#its.unstage(paths); return ""; }
    // Only what differs is written, so that all else keeps its time.
    const changed = new Set((await this.#its.letters(this.#its.look())).filter(({ now }) => now !== " ").map(({ path }) => path));
    await this.#its.restore(paths.filter((path) => changed.has(path)));
    return "";
  }

  async run(): Promise<GitResult<"words">> {
    const said = await this[this.#given.word]();
    if (said instanceof Uint8Array) return { exitCode: 0, output: letters(said) };
    const { exitCode, text } = typeof said === "string" ? { exitCode: 0, text: said } : said;
    return { exitCode, output: letters(bytesOf(text)) };
  }
}
/** In the short list, a name with a space stands in quotes. */
const spaced = (name: string) => (name.includes(" ") && !name.startsWith('"') ? `"${name}"` : name);

/** `folder`: where the command stands, from the folder of the repository. `author`: whose name a commit carries; without one it is the assistant's. */
export const runWords = (repository: Repository, args: readonly string[], folder: string, author?: { name: string; email: string }): Promise<GitResult<"words">> => new Words(repository, folder, needKnown(args), author).run();
