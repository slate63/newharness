import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { FileChange } from "@newharness/protocol";
import type { Mount } from "@newharness/sandbox";
import { UserError } from "../../errors.ts";
import { isTemporary, temporaryGlob } from "../files.ts";
import { runConfined } from "../programs.ts";
import { branchOf, type Credential, type GitAuthor, type GitCommit, type GitFile, type GitPlace, type GitState, type GitWork, isBranchName, isPlainName, readSmall, standOf } from "./git-work.ts";

const gitLimit = 600_000;
/** The server's own git: no hooks, no odd transports, no prompts, no submodules. */
const gitOptions = "-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.https.allow=always -c protocol.http.allow=always -c credential.helper= -c submodule.recurse=false -c core.askPass=/ask/ask.sh";
/** Fixed here, because a file in the repository can point git at another place for its config, where a command could have written one. */
export const ownRepository = { GIT_DIR: "/workspace/.git", GIT_COMMON_DIR: "/workspace/.git", GIT_WORK_TREE: "/workspace" };
/** Names repositories inside the workspace, or below a folder, where the target has a file. Git would remove them, with everything only they hold. */
const nestedInTheWay = (target: string) => `g ls-files -sz | while IFS= read -r -d '' entry; do case "$entry" in 160000\\ *) ;; *) continue;; esac; path=\${entry#*$'\\t'}; [ -d "$path" ] && [ -n "$(ls -A -- "$path")" ] || continue; at=$path; while :; do case "$(GIT_LITERAL_PATHSPECS=1 g ls-tree ${target} -- "$at")" in 100*|120*) printf '%s\\n' "$path"; break;; esac; case "$at" in */*) at=\${at%/*};; *) break;; esac; done; done`;
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

const otherAddress = "the sign-in is for another address";
/** Git asks this program for the sign-in and names the address it is for. After a redirect that can be another scheme or port of the same host, which gets nothing. */
export const answerer = `#!/bin/sh
if [ -n "$NH_GIT_SCHEME" ]; then
  case "$1" in
    "Username for '$NH_GIT_SCHEME$NH_GIT_HOST': "|"Password for '$NH_GIT_SCHEME$NH_GIT_HOST': "|"Password for '$NH_GIT_SCHEME"*"@$NH_GIT_HOST': ") ;;
    *) echo "${otherAddress}" >&2; exit 1;;
  esac
fi
case "$1" in Username*) printf "%s" "$NH_GIT_USERNAME";; *) printf "%s" "$NH_GIT_PASSWORD";; esac
`;

/** A host can repeat what it was sent: the password, or the header it travels in. */
export function without(credential: Credential | null, text: string): string {
  if (!credential?.password) return text;
  const { username, password } = credential;
  return text.replaceAll(Buffer.from(`${username}:${password}`).toString("base64"), "...").replaceAll(password, "...");
}

/**
 * For a sign-in that belongs to a whole host: git follows no redirect, so that nothing but this address sees it. Some hosts lead on from an address
 * without `.git`, so that is asked for with it. The repository's config keeps the address as it is.
 */
export function onlyThere(origin: URL): Record<string, string> {
  const path = origin.pathname.replace(/\/+$/, ""), wanted = `${origin.origin}${path}.git`;
  const settings = [["http.followRedirects", "false"], ...(path.endsWith(".git") || origin.search || origin.hash ? [] : [[`url.${wanted}.insteadOf`, origin.href]])];
  return Object.fromEntries([["GIT_CONFIG_COUNT", String(settings.length)], ...settings.flatMap(([key = "", value = ""], at) => [[`GIT_CONFIG_KEY_${at}`, key], [`GIT_CONFIG_VALUE_${at}`, value]])]) as Record<string, string>;
}

/** Lists and diffs can be long. */
const mostOutput = 64 * 1024 * 1024;
const longestDiff = 400_000;
/** Names go to git as arguments, and the system takes only so many. */
const mostNameBytes = 1_000_000;
/** The repository's config decides nothing about how a diff looks, and names no program for it. */
const diffOptions = "--raw --numstat -p -z --no-abbrev --no-renames --no-ext-diff --no-textconv --no-color --no-relative --src-prefix=a/ --dst-prefix=b/ -U3 --inter-hunk-context=0 --submodule=short --ignore-submodules=dirty";
/** In the middle of one of these, a commit of single files would lose what is being put together. */
const unfinishedWork = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
const isCommit = (text: string) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text);
const isRef = (text: string) => text.startsWith("refs/") && isBranchName(text.slice("refs/".length));

export type NativeGitServices = {
  /** The workspace for a program. It is asked each time, and throws when git may not write there, or when the folder may no longer be used. */
  mount: (writable: boolean) => Mount;
  /** A folder of the person's own for what one action needs. */
  temporary: string;
  /** The way to the origin's host, while the work is guarded. */
  egressSocket: () => Promise<string | undefined>;
};

type HereOptions = { writable?: boolean; args?: string[]; environment?: Record<string, string>; maxBytes?: number };

/** The git program, always in the command sandbox: a repository can hold what makes git start other programs. */
export class NativeGit implements GitWork {
  readonly #place: GitPlace;
  readonly #s: NativeGitServices;
  constructor(place: GitPlace, services: NativeGitServices) { this.#place = place; this.#s = services; }

  /** With the network and the sign-in. Only inside `guarded`. */
  async #online(command: string, signal: AbortSignal, cloning = false): Promise<void> {
    const { origin, workspaceId } = this.#place;
    const ask = join(this.#s.temporary, `ask-${workspaceId}`);
    try {
      mkdirSync(ask, { recursive: true, mode: 0o700 });
      writeFileSync(join(ask, "ask.sh"), answerer);
      chmodSync(join(ask, "ask.sh"), 0o700);
      const egressSocket = await this.#s.egressSocket();
      const credential = this.#place.credential();
      const result = await runConfined([this.#s.mount(true), { host: ask, inside: "/ask", writable: false }], ["/bin/bash", "-c", `git ${gitOptions} ${command} 2>&1`], {
        timeoutMs: gitLimit, signal, ...(egressSocket ? { egressSocket } : {}), environment: { ...(cloning ? {} : ownRepository), ...(credential && origin ? { NH_GIT_SCHEME: `${origin.protocol}//`, NH_GIT_HOST: origin.host, NH_GIT_USERNAME: credential.username, NH_GIT_PASSWORD: credential.password, ...(credential.ofHost ? onlyThere(origin) : {}) } : {}) },
      });
      if (signal.aborted) throw new UserError("unavailable", "This was stopped.");
      if (result.exitCode !== 0) {
        const { output } = result;
        if (origin && (output.includes(otherAddress) || (credential?.ofHost && /returned error: 30[1278]\b/.test(output)))) throw new UserError("unavailable", `The git host sends this repository on to another address, and your sign-in is only for ${origin.origin}. Clone it again from its new address.`);
        const text = output.trim().split("\n").filter((line) => !/^(remote: )?(Enumerating|Counting|Compressing|Receiving|Resolving)/.test(line)).slice(-4).join(" ");
        throw new UserError("unavailable", /Authentication failed|could not read (Username|Password)|403/i.test(text) ? "The git host refused the username or token." : `Git said: ${without(credential, text).slice(0, 400) || "nothing"}`);
      }
    } finally { rmSync(ask, { recursive: true, force: true }); }
  }
  /** On the files alone, without any network. */
  async #here(script: string, { writable = false, args = [], environment = {}, maxBytes }: HereOptions = {}) {
    const mount = this.#s.mount(writable);
    // An offered folder can be a whole disk, and nobody waits minutes for the name of its branch.
    return runConfined([mount], ["/bin/bash", "-c", `g() { git ${gitOptions} "$@"; }; ${script}`, ...(args.length ? ["git", ...args] : [])], { timeoutMs: mount.noLink ? 10_000 : 120_000, environment: { ...ownRepository, ...environment }, ...(maxBytes ? { maxBytes } : {}) });
  }
  /** What git answers, without its warnings, which are only for the message when it fails. */
  async #says(command: string, options: HereOptions = {}): Promise<string> { return (await this.#answer(command, options)).output; }
  async #answer(command: string, options: HereOptions): Promise<{ output: string; truncated: boolean }> {
    const { exitCode, output, truncated } = await this.#here(`{ ${command}; } 2>/tmp/said || { code=$?; cat /tmp/said; exit $code; }`, options);
    if (exitCode !== 0) throw new UserError("unavailable", `Git said: ${output.trim().slice(-400) || "nothing"}`);
    return { output, truncated };
  }
  #has(path: string): boolean { return lstatSync(join(this.#place.folder, path), { throwIfNoEntry: false }) !== undefined; }
  #isRepository(): boolean { return lstatSync(join(this.#place.folder, ".git"), { throwIfNoEntry: false })?.isDirectory() ?? false; }
  #needRepository(): void {
    if (!this.#isRepository()) throw new UserError("unavailable", "This workspace has no git repository, so it has no branches.");
    if (this.#has(".git/reftable")) throw new UserError("unavailable", "This repository keeps its branches in a format that is not supported here (reftable).");
  }
  /** The branch it is on, or null. */
  #branch(): string | null { return branchOf(standOf(this.#place.folder)?.place); }
  #isPartial(): boolean { return this.#has(".git/shallow"); }

  /** Tells no progress: git gives none where nobody watches. */
  async clone({ branch, depth, signal }: Parameters<GitWork["clone"]>[0]): Promise<{ partial: boolean; lfs: boolean; submodules: boolean }> {
    const { origin, folder } = this.#place;
    if (!origin) throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    await this.#place.guarded("cloning", () => this.#online(`clone --no-recurse-submodules ${depth === null ? "" : `--depth ${depth} --no-tags `}${branch ? `--branch ${quote(branch)}` : ""} -- ${quote(origin.href)} .`, signal, true));
    return { partial: this.#isPartial(), lfs: /\bfilter=lfs\b/.test(Buffer.from(readSmall(folder, ".gitattributes", 1_000_000) ?? "").toString("utf8")), submodules: this.#has(".gitmodules") };
  }
  async remote(action: "fetch" | "pull" | "push", { branch, all = false, signal }: Parameters<GitWork["remote"]>[1]): Promise<void> {
    if (action !== "fetch" && !isBranchName(branch)) throw new UserError("invalid", "That is not a name a branch can have.");
    await this.#place.guarded(`${action}ing`, () => {
      const whole = all && this.#isPartial() ? "--unshallow " : "";
      // Each names both sides, so that nothing has to be noted in the config.
      const command = { fetch: `fetch ${whole}--prune --no-recurse-submodules origin`, pull: `pull ${whole}--ff-only --no-recurse-submodules origin ${quote(`refs/heads/${branch}`)}`, push: `push --no-recurse-submodules origin ${quote(`HEAD:refs/heads/${branch}`)}` }[action];
      return this.#online(command, signal);
    });
  }
  async fetchRef(ref: string, as: string, { depth, signal }: Parameters<GitWork["fetchRef"]>[2]): Promise<string> {
    if (!isRef(ref) || !isRef(as) || !as.startsWith("refs/newharness/")) throw new UserError("invalid", "That is not a name that can be fetched.");
    return this.#place.guarded("fetching", async () => {
      // A depth would cut off the history of a workspace that has all of it.
      await this.#online(`fetch ${depth !== null && this.#isPartial() ? `--depth ${depth} ` : ""}--no-tags --no-write-fetch-head --no-recurse-submodules origin ${quote(`+${ref}:${as}`)}`, signal);
      return this.#needCommit(as);
    });
  }

  async state(): Promise<GitState | null> {
    if (!this.#isRepository()) return null;
    // A branch follows the one of its name on the host. One the host does not have is all to push.
    const script = "g status --porcelain=v2 --branch --ignore-submodules=all || exit 1; b=$(g symbolic-ref -q HEAD) || exit 0; b=${b#refs/heads/}; printf '\\n# between '; g rev-list --left-right --count \"HEAD...refs/remotes/origin/$b\" -- 2>/dev/null || g rev-list --count HEAD --not --remotes=origin -- 2>/dev/null || true";
    const { exitCode, output } = await this.#here(script);
    if (exitCode !== 0) return null;
    const [, ahead = "0", behind = "0"] = (this.#place.origin && /^# between (\d+)(?:\s+(\d+))?/m.exec(output)) || [];
    return { branch: /^# branch\.head (.+)$/m.exec(output)?.[1] ?? "", changed: output.split("\n").filter((line) => /^[12u?] /.test(line)).length, ahead: Number(ahead), behind: Number(behind), partial: this.#isPartial() };
  }
  async branches(): Promise<{ name: string; local: boolean }[]> {
    this.#needRepository();
    const lines = (await this.#says("g for-each-ref --sort=-committerdate --format='%(refname)' refs/heads refs/remotes/origin")).split("\n");
    const found = new Map<string, boolean>();
    for (const line of lines) {
      const [, where, name = ""] = /^refs\/(heads|remotes\/origin)\/(.+)$/.exec(line) ?? [];
      if (!isBranchName(name)) continue;
      if (where === "heads") found.set(name, true);
      else if (!found.has(name)) found.set(name, false);
    }
    return [...found].map(([name, local]) => ({ name, local }));
  }

  async switchTo(branch: string, make: boolean, from?: { commit: string; known: string | null }): Promise<void> {
    this.#needRepository();
    if (!(make || from ? isPlainName(branch) : isBranchName(branch))) throw new UserError("invalid", "That is not a name a branch can have.");
    await this.#place.minding(async () => {
      if (from) return this.#follow(branch, from);
      const has = async (ref: string) => (await this.#here(`g show-ref --verify --quiet ${quote(ref)}`)).exitCode === 0;
      const local = await has(`refs/heads/${branch}`);
      const onHost = await has(`refs/remotes/origin/${branch}`);
      if (make && (local || onHost)) throw new UserError("conflict", `There is a branch named ${branch} already.`);
      if (!make && !local && !onHost) throw new UserError("not-found", `There is no branch named ${branch} here. Fetch first if it is new on the git host.`);
      // Git also takes ignored files for something it may write over, unless told otherwise. And nothing is noted in the config, which must stay as the clone left it.
      if (make) { await this.#says(`g switch --no-overwrite-ignore --no-track -c ${quote(branch)}`, { writable: true }); return; }
      await this.#needCommitted();
      const target = quote(local ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`);
      await this.#needNothingInTheWay(branch, target);
      await this.#change(branch, local ? undefined : target);
    });
  }
  /** For a branch that belongs to somebody else's work, such as a pull request. */
  async #follow(branch: string, { commit, known }: { commit: string; known: string | null }): Promise<void> {
    if (!isCommit(commit) || (await this.commitOf(commit)) !== commit) throw new UserError("not-found", "That commit is not in this workspace. Fetch it first.");
    await this.#needCommitted();
    const own = await this.commitOf(`refs/heads/${branch}`);
    if (own && own !== commit && own !== known && (await this.#here(`g merge-base --is-ancestor ${own} ${commit}`)).exitCode !== 0) {
      throw new UserError("conflict", `The branch ${branch} has commits of its own. Rename it or push them first.`);
    }
    await this.#needNothingInTheWay(branch, commit);
    // Git moves the branch only once the files are there, so a refusal leaves both as they were.
    if (own && own !== commit) await this.#says(`g switch --no-overwrite-ignore --no-track -C ${quote(branch)} ${commit}`, { writable: true });
    else await this.#change(branch, own ? undefined : commit);
  }
  /** `madeAt`: the branch is not there yet. */
  async #change(branch: string, madeAt?: string): Promise<void> {
    // Made before any file is touched: git finds out only afterwards that a name cannot be had beside another, such as a/b beside a.
    if (madeAt !== undefined) await this.#says(`g branch --no-track ${quote(branch)} ${madeAt}`, { writable: true });
    try { await this.#says(`g switch --no-overwrite-ignore --no-guess ${quote(branch)}`, { writable: true }); }
    catch (error) {
      if (madeAt !== undefined && this.#branch() !== branch) await this.#here(`g update-ref -d ${quote(`refs/heads/${branch}`)}`, { writable: true });
      throw error;
    }
  }
  async #needCommitted(): Promise<void> {
    const changed = (await this.#says("g status --porcelain --untracked-files=no --ignore-submodules=all")).split("\n").filter(Boolean).length;
    if (changed) throw new UserError("conflict", `${changed === 1 ? "1 file has changes that are" : `${changed} files have changes that are`} not committed. Commit them first, or make a new branch, which takes them along.`);
    // Between branches, commits that no branch holds would be out of reach afterwards.
    if (!this.#branch() && !/^refs\//m.test(await this.#says("g for-each-ref --count=1 --contains HEAD --format='%(refname)' refs/heads refs/remotes refs/tags"))) {
      throw new UserError("conflict", "The workspace has commits that are on no branch, and switching would lose them. Make a new branch first, which keeps them.");
    }
  }
  /** `target` is ready for the shell. */
  async #needNothingInTheWay(branch: string, target: string): Promise<void> {
    const lost = (await this.#says(nestedInTheWay(target))).trim();
    if (lost) throw new UserError("conflict", `${lost.split("\n")[0]} is a repository of its own, and ${branch} has a file in its place, so switching would delete it. Move it out of the workspace first.`);
  }

  async status(): Promise<GitFile[]> {
    this.#needRepository();
    const { output, truncated } = await this.#answer("g status --porcelain=v1 -z --no-renames --untracked-files=all --ignore-submodules=all", { maxBytes: mostOutput });
    if (truncated) throw new UserError("unavailable", "Too many files have changed to list them.");
    const found = new Map<string, GitFile["state"]>();
    for (const entry of output.split("\0")) {
      const [staged, now, path] = [entry[0], entry[1], entry.slice(3)];
      // What ends in a slash is a repository inside this one. What was added and is gone again never was in a commit.
      if (!path || path.endsWith("/") || isTemporary(basename(path)) || (staged === "A" && now === "D")) continue;
      const unmerged = staged === "U" || now === "U" || (staged === "A" && now === "A");
      const state = unmerged ? "changed" : now === "D" || (staged === "D" && now === " ") ? "deleted" : staged === "?" || staged === "A" || now === "A" ? "new" : "changed";
      // Listed twice: taken out of git's list, and there all the same.
      found.set(path, found.has(path) ? "changed" : state);
    }
    return [...found].map(([path, state]) => ({ path, state }));
  }
  async commitOf(ref: string): Promise<string | undefined> {
    this.#needRepository();
    if (!/^[^-\p{C}][^\p{C}]*$/u.test(ref)) return undefined;
    const { exitCode, output } = await this.#here(`g rev-parse --quiet --verify ${quote(`${ref}^{commit}`)} 2>/dev/null`);
    const commit = output.trim();
    return exitCode === 0 && isCommit(commit) ? commit : undefined;
  }
  async #needCommit(ref: string): Promise<string> {
    const commit = await this.commitOf(ref);
    if (!commit) throw new UserError("not-found", "There is no such commit in this workspace.");
    return commit;
  }
  async diff(from: string, to: string | null, { fromAncestor = false }: { fromAncestor?: boolean } = {}): Promise<FileChange[]> {
    let start = await this.#needCommit(from);
    const end = to === null ? null : await this.#needCommit(to);
    if (fromAncestor) {
      const { output } = await this.#here(`g merge-base ${start} ${end ?? "HEAD"} 2>/dev/null`);
      start = output.trim();
      if (!isCommit(start)) throw new UserError("not-found", "The two have no commit in common.");
    }
    // The files now, with those git does not know yet: they are noted in a list of our own, and nothing is written in the workspace.
    const withNew = `mkdir -p /tmp/objects && { [ ! -f .git/index ] || cp .git/index /tmp/index; } && export GIT_INDEX_FILE=/tmp/index GIT_OBJECT_DIRECTORY=/tmp/objects GIT_ALTERNATE_OBJECT_DIRECTORIES=/workspace/.git/objects && { [ -z "$(g ls-files --unmerged)" ] || g read-tree HEAD; } && g ls-files -z --others --exclude-standard --exclude=${quote(temporaryGlob)} > /tmp/others && while IFS= read -r -d '' path; do case "$path" in */) ;; *) printf '%s\\0' "$path";; esac; done < /tmp/others > /tmp/new && { [ ! -s /tmp/new ] || GIT_LITERAL_PATHSPECS=1 g add --intent-to-add --pathspec-from-file=/tmp/new --pathspec-file-nul; } && `;
    const { output, truncated } = await this.#answer(`${end ? "" : withNew}g -c core.quotePath=false -c diff.autoRefreshIndex=true diff ${diffOptions} ${start} ${end ?? ""} --`, { maxBytes: mostOutput });
    return changesIn(output, truncated);
  }
  async log(limit: number): Promise<GitCommit[]> {
    if (!(await this.commitOf("HEAD"))) return [];
    const output = await this.#says(`g log --max-count=${Math.max(0, Math.trunc(limit))} --no-show-signature --no-color --no-patch --encoding=UTF-8 --format='%H%x00%an%x00%aI%x00%s%x00' HEAD --`, { maxBytes: mostOutput });
    const parts = output.split("\0");
    const commits: GitCommit[] = [];
    for (let at = 0; at + 4 < parts.length; at += 4) {
      const [id = "", author = "", when = "", subject = ""] = parts.slice(at, at + 4);
      commits.push({ id: id.trim(), author, at: when, subject });
    }
    return commits;
  }
  async commit({ message, author, paths }: { message: string; author: GitAuthor; paths: string[] }): Promise<string> {
    this.#needRepository();
    if (!paths.length) throw new UserError("invalid", "Choose at least one file to commit.");
    if (!message.trim() || message.includes("\0")) throw new UserError("invalid", "Write what the commit is about.");
    if (Buffer.byteLength(paths.join("\0") + message) > mostNameBytes) throw new UserError("invalid", "That is too much for one commit. Choose fewer files.");
    if (unfinishedWork.some((name) => this.#has(`.git/${name}`))) throw new UserError("conflict", "Git is in the middle of a merge or a rebase here. Finish that first.");
    const states = new Map((await this.status()).map(({ path, state }) => [path, state]));
    const unknown = paths.find((path) => !states.has(path));
    if (unknown !== undefined) throw new UserError("conflict", `${unknown} has no changes that could be committed. Look again.`);
    const chosen = [...new Set(paths)];
    const gone = chosen.filter((path) => states.get(path) === "deleted");
    // The commit is put together in a list of its own, so that what else was put forward stays out. These commands take names, no patterns. What is gone goes first: a file can stand where a folder was.
    const script = `message=$1; gone=$2; shift 2; put() { { [ "$gone" -eq 0 ] || g update-index --force-remove -- "\${@:1:$gone}"; } && shift "$gone" && { [ $# -eq 0 ] || g update-index --add -- "$@"; }; }; { ! g rev-parse --quiet --verify HEAD >/dev/null || GIT_INDEX_FILE=/tmp/index g read-tree HEAD; } && GIT_INDEX_FILE=/tmp/index put "$@" && put "$@" && GIT_INDEX_FILE=/tmp/index g -c gc.auto=0 -c maintenance.auto=false -c i18n.commitEncoding=UTF-8 commit --quiet --no-verify --no-gpg-sign --no-status --cleanup=whitespace --message="$message" >&2 && g rev-parse --verify HEAD`;
    const commit = (await this.#says(script, {
      writable: true, args: [message, String(gone.length), ...gone, ...chosen.filter((path) => states.get(path) !== "deleted")],
      environment: { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email },
    })).trim();
    if (!isCommit(commit)) throw new UserError("unavailable", "Git named no commit.");
    return commit;
  }
}

/** Reads `--raw --numstat -p -z`: both lists with their names as they are, then the diffs in the order of the first list. */
export function changesIn(output: string, truncated: boolean): FileChange[] {
  const files: { path: string; kind: string }[] = [];
  let at = 0;
  const next = (): string => { const end = output.indexOf("\0", at); const part = output.slice(at, end < 0 ? output.length : end); at = end < 0 ? output.length : end + 1; return part; };
  while (output[at] === ":") { const kind = next().at(-1) ?? ""; files.push({ kind, path: next() }); }
  const counts = new Map<string, [string, string]>();
  while (at < output.length && output[at] !== "\0" && !output.startsWith("diff --git ", at)) {
    const [added = "", removed = "", ...path] = next().split("\t");
    counts.set(path.join("\t"), [added, removed]);
  }
  if (output[at] === "\0") at++;
  // A line of a file never begins like this: it has a sign or a space in front.
  const patches = output.slice(at).split(/\n(?=diff --git )/);
  if (truncated) patches.pop();
  let read = 0;
  return files.map(({ path, kind }) => {
    // A file that became a link, or the other way round, is shown as one that went and one that came.
    const patch = patches.slice(read, read += kind === "T" ? 2 : 1).map((part) => (part.endsWith("\n") || !part ? part : `${part}\n`)).join("");
    const [added, removed] = counts.get(path) ?? ["0", "0"];
    const binary = added === "-";
    return { path, binary, added: Number(added) || 0, removed: Number(removed) || 0, status: kind === "A" ? "added" as const : kind === "D" ? "deleted" as const : "modified" as const, diff: binary ? "" : patch.slice(0, longestDiff) };
  });
}
