import type { FileChange, Pull, PullFacts, PullThread, Workspace } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { gitHosts } from "../git-hosts/index.ts";
import type { FullAdapter, HostRequest } from "../git-hosts/types.ts";
import type { Services } from "../server/services.ts";
import { inUse, rememberPlaces } from "../server/session-place.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { commitWork, inside, needWorkflowsShown, pullRef, workAuthor } from "./commit.ts";
import type { Round, Tries } from "./fix.ts";
import { shownToPerson } from "./strangers.ts";

/** What is kept of a pull request. The texts are as the host gave them. */
export type StoredPull = PullFacts & Pick<Pull, "conversationId" | "remarksCut" | "watching" | "fixing" | "checkedAt"> & {
  /** The newest commit that was fetched or pushed here, as the branch `pull/<number>` was given it. */
  known: string | null;
  /** When the person last looked at it. */
  askedAt: string;
  /** When something in it last was another than before. */
  changedAt?: string;
  /** What goes on without the person: the round under way, how often each check failed, and the commit the last round began for. */
  round?: Round | undefined; tries?: Tries | undefined; triedAt?: string | undefined;
};
export type KeptPull = StoredPull & Pick<Pull, "id" | "version" | "workspaceId" | "hostId">;
/** `byPerson`: a person asked for it and sees it. */
type Taker = (space: UserSpace, before: KeptPull, after: KeptPull, byPerson: boolean) => void;
type Place = { adapter: FullAdapter; ask: HostRequest; path: string; hostId: string };

/** As many files as a host is asked for. */
const mostFiles = 3000;
/** Where the hosts' lists of remarks are cut: so many of a kind, and so much text. */
const mostRemarks = 500, mostRemarkText = 2_000_000;
const longestLog = 2_000_000;
/** Open ones that are missing in the host's list are asked for one by one, at most so many at a time. */
const mostMissing = 10, listed = 50;
const keptDays = 30, day = 24 * 60 * 60_000, longestAsk = 5 * 60_000;
const movedOn = "Someone added commits since you looked.";
const fromFork = "This pull request comes from a fork, so changes cannot be pushed to it here.";

function isCut(threads: readonly PullThread[]): boolean {
  let onWhole = 0, onLines = 0, text = 0;
  for (const { path, comments } of threads) {
    if (path) onLines += comments.length; else onWhole += comments.length;
    for (const remark of comments) text += remark.text.length;
  }
  return threads.length >= mostRemarks || onWhole >= mostRemarks || onLines >= mostRemarks || text >= mostRemarkText;
}
/** What a program writes to colour a terminal, to move about in it, or to name its window. */
const escape = String.fromCharCode(27), bell = String.fromCharCode(7);
const terminalCodes = new RegExp(`${escape}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${bell}${escape}]*(?:${bell}|${escape}\\\\)?)`, "g");
/** Without those, and without characters nobody sees. */
const plainLog = (text: string): string => text.replace(/\r\n?/g, "\n").replace(terminalCodes, "").replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "");

/** The pull requests of a person's workspaces: what the hosts said of them last, and what the person does with them. */
export class Pulls {
  readonly #s: Services;
  /** Workspaces in which one of these steps is going on. */
  readonly #busy = new Map<string, string>();
  readonly #takers: Taker[] = [];
  constructor(services: Services) { this.#s = services; }

  /** Called after the host said something of a pull request that was kept before. */
  onTaken(taker: Taker): void { this.#takers.push(taker); }
  /** The name of the account it is asked with, or nothing. */
  accountOf(space: UserSpace, { hostId }: KeptPull): string { return gitHosts(this.#s).signIns(space).find(({ id }) => id === hostId)?.userName ?? ""; }

  // ----- what is kept -----

  #all(space: UserSpace, where: "id" | "workspace_id" | "watched", value: string): KeptPull[] {
    const rows = where === "watched" ? space.db.all("SELECT * FROM pulls ORDER BY id") : space.db.all(`SELECT * FROM pulls WHERE ${where} = ? ORDER BY number DESC`, value);
    return rows.map((row) => ({ ...(JSON.parse(String(row.body)) as StoredPull), id: String(row.id), version: Number(row.version), workspaceId: String(row.workspace_id), hostId: String(row.host_id) }));
  }
  /** One of this person's, or it is not there. */
  kept(space: UserSpace, id: string): KeptPull {
    const [pull] = this.#all(space, "id", id);
    if (!pull) throw notFound("pull request");
    return pull;
  }
  /** Those that are watched. */
  watched(space: UserSpace): KeptPull[] { return this.#all(space, "watched", "").filter(({ watching }) => watching); }
  shown(space: UserSpace, { known: _known, askedAt: _askedAt, changedAt: _changedAt, round: _round, tries: _tries, triedAt: _triedAt, ...pull }: KeptPull): Pull {
    return shownToPerson({ ...pull, conversationId: pull.conversationId !== null && this.#hasConversation(space, pull.conversationId) ? pull.conversationId : null });
  }
  #hasConversation(space: UserSpace, id: string): boolean { try { space.conversation(id); return true; } catch (error) { if (error instanceof UserError) return false; throw error; } }

  /** Writes it, and tells the person's pages when something in it is another than before. That it was asked for says nothing new. */
  keep(space: UserSpace, { id, version: _version, workspaceId, hostId, ...stored }: Omit<KeptPull, "version"> & { version?: number }): KeptPull {
    const { checkedAt: _checkedAt, askedAt: _askedAt, known: _known, changedAt: _changedAt, round: _round, tries: _tries, triedAt: _triedAt, ...said } = stored;
    const hash = sha256(JSON.stringify(said)), before = space.db.get("SELECT hash FROM pulls WHERE id = ?", id);
    const isNew = before?.hash !== hash;
    if (isNew) stored.changedAt = now();
    space.db.run(
      `INSERT INTO pulls (id, version, hash, updated_at, workspace_id, host_id, number, body) VALUES (?, 1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET version = pulls.version + ?, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body`,
      id, hash, now(), workspaceId, hostId, stored.number, JSON.stringify(stored), isNew ? 1 : 0,
    );
    const kept = this.kept(space, id);
    if (isNew) this.#s.bus.toUser(space.id, { type: "pull.changed", pull: this.shown(space, kept) });
    return kept;
  }
  /** What the host says now, beside what the person chose. Looked for by its number, because it may have been kept meanwhile. */
  #take(space: UserSpace, workspaceId: string, hostId: string, facts: PullFacts, change: Partial<StoredPull> = {}, byPerson = true): KeptPull {
    const before = this.#all(space, "workspace_id", workspaceId).find((each) => each.hostId === hostId && each.number === facts.number);
    const at = now();
    const after = this.keep(space, {
      conversationId: null, watching: false, fixing: null, known: null, askedAt: at, id: newId(), workspaceId, hostId, ...before, ...facts, remarksCut: isCut(facts.threads), checkedAt: at, ...change,
    });
    if (before) for (const taker of this.#takers) taker(space, before, after, byPerson);
    return this.kept(space, after.id);
  }

  list(space: UserSpace, workspaceId: string): Pull[] {
    // Refuses a workspace that is not this person's.
    this.#s.workspaceManager.kind(space, workspaceId);
    return this.#all(space, "workspace_id", workspaceId).map((pull) => this.shown(space, pull));
  }
  get(space: UserSpace, id: string): Pull {
    const pull = this.kept(space, id);
    if (Date.now() - Date.parse(pull.askedAt) > day) this.keep(space, { ...pull, askedAt: now() });
    return this.shown(space, pull);
  }
  /** Those that nobody watches and nobody looked at for long can be asked for again. */
  forgetOld(space: UserSpace): void {
    for (const { id, watching, askedAt } of this.#all(space, "watched", "")) if (!watching && Date.now() - Date.parse(askedAt) > keptDays * day) space.db.run("DELETE FROM pulls WHERE id = ?", id);
  }

  // ----- asking the host -----

  /** The way to the host of a workspace, with the saved account. `hostId`: the one it was found with. */
  async #at(space: UserSpace, workspaceId: string, hostId?: string): Promise<Place> {
    const address = this.#s.workspaceManager.clonedFrom(space, workspaceId);
    if (address === null) throw new UserError("invalid", "Only a cloned workspace has a git host to talk to.");
    const hosts = gitHosts(this.#s), repository = hosts.parse(address)?.repository;
    if (!repository) throw new UserError("invalid", "The address this workspace was cloned from is not that of a repository at a git host.");
    const id = hostId ?? hosts.accountFor(space, repository)?.id;
    if (!id) throw new UserError("invalid", `Save a token for ${new URL(repository.address).host} in the settings under Git hosts first.`);
    const { adapter, ask } = await hosts.connect(space, repository, { purpose: "git", signal: AbortSignal.timeout(longestAsk), hostId: id });
    return { adapter, ask, path: repository.path, hostId: id };
  }
  #of(space: UserSpace, { workspaceId, hostId }: KeptPull): Promise<Place> { return this.#at(space, workspaceId, hostId); }

  /** One with its checks and remarks. */
  async refresh(space: UserSpace, id: string, isLookedAt = true): Promise<KeptPull> {
    const pull = this.kept(space, id), { adapter, ask, path, hostId } = await this.#of(space, pull);
    const facts = await adapter.read(ask, path, pull.number);
    // Its workspace may have been deleted while the host was asked.
    this.kept(space, id);
    return this.#take(space, pull.workspaceId, hostId, facts, isLookedAt ? { askedAt: now() } : {}, isLookedAt);
  }
  async refreshAll(space: UserSpace, workspaceId: string): Promise<Pull[]> {
    const { adapter, ask, path, hostId } = await this.#at(space, workspaceId);
    const found = await adapter.list(ask, path);
    this.#s.workspaceManager.kind(space, workspaceId);
    const before = this.#all(space, "workspace_id", workspaceId).filter((each) => each.hostId === hostId);
    for (const facts of found) {
      // A list says nothing of checks and remarks. The checks that are kept hold as long as they are about the same commit.
      const old = before.find(({ number }) => number === facts.number), isSame = old?.headCommit === facts.headCommit && old.base === facts.base;
      this.#take(space, workspaceId, hostId, {
        ...facts, threads: old?.threads ?? [], checks: isSame ? old.checks : [], checksPartial: isSame ? old.checksPartial : facts.checksPartial,
        ...(isSame && facts.mergeable === "unknown" ? { mergeable: old.mergeable, why: old.why } : {}),
      });
    }
    // What was open and is not in the list any more was merged or closed, unless the list is only the newest part.
    const missing = found.length < listed ? before.filter(({ state, number }) => state === "open" && !found.some((each) => each.number === number)) : [];
    for (const { id } of missing.slice(0, mostMissing)) await this.refresh(space, id, false);
    return this.list(space, workspaceId);
  }
  async changes(space: UserSpace, id: string): Promise<{ files: FileChange[]; more: boolean }> {
    const pull = this.kept(space, id), { adapter, ask, path } = await this.#of(space, pull);
    const files = await adapter.changes(ask, path, pull.number);
    return { files, more: files.length >= mostFiles };
  }
  /** A file of one of its commits, or nothing when it is not there. */
  async fileAt(space: UserSpace, id: string, commit: string, path: string, mostBytes: number): Promise<Uint8Array | undefined> {
    const { workspaceId, hostId } = this.kept(space, id), address = this.#s.workspaceManager.clonedFrom(space, workspaceId), hosts = gitHosts(this.#s), repository = address === null ? undefined : hosts.parse(address)?.repository;
    return repository && hosts.file(space, repository, commit, path, { purpose: "git", signal: AbortSignal.timeout(longestAsk), hostId, mostBytes });
  }
  /** Remarks on lines of one commit, as one review that neither approves nor refuses. */
  async review(space: UserSpace, id: string, input: Parameters<FullAdapter["review"]>[3]): Promise<void> {
    const pull = this.kept(space, id), { adapter, ask, path } = await this.#of(space, pull);
    await adapter.review(ask, path, pull.number, input);
  }
  async log(space: UserSpace, id: string, checkId: string): Promise<string | null> {
    const { adapter, ask, path } = await this.#of(space, this.kept(space, id));
    const log = await adapter.log(ask, path, checkId);
    if (log === null) return null;
    const text = plainLog(log);
    if (text.length <= longestLog) return text;
    const end = text.slice(-longestLog);
    return end.slice(end.indexOf("\n") + 1);
  }

  // ----- what the person does -----

  /** One step at a time in each workspace. Git itself marks the workspace as busy only while it works. */
  async #step<T>(workspaceId: string, doing: string, work: () => Promise<T>): Promise<T> {
    const other = this.#busy.get(workspaceId);
    if (other) throw new UserError("conflict", `This workspace is busy: ${other}.`);
    this.#busy.set(workspaceId, doing);
    try { return await work(); } finally { this.#busy.delete(workspaceId); }
  }

  async checkout(space: UserSpace, id: string): Promise<Workspace> {
    const { workspaceId, number } = this.kept(space, id), manager = this.#s.workspaceManager;
    return this.#step(workspaceId, "switching branch", async () => {
      const pull = this.kept(space, id), { adapter } = await this.#of(space, pull);
      const git = manager.git(space, workspaceId);
      // It marks the workspace as busy by itself, so it ends before the switch begins.
      const commit = await git.fetchRef(adapter.headRef(number), pullRef(number), { depth: null, signal: AbortSignal.timeout(longestAsk) });
      try {
        await manager.alone(workspaceId, "switching branch", () => {
          const reason = inUse(this.#s, space, workspaceId);
          if (!reason) rememberPlaces(this.#s, space, workspaceId);
          return reason;
        }, () => git.switchTo(`pull/${number}`, false, { commit, known: pull.known }));
      } finally { this.#s.bus.toUser(space.id, { type: "workspaces.changed" }); }
      this.keep(space, { ...this.kept(space, id), known: commit });
      await manager.measure(space, workspaceId);
      return manager.describe(space, workspaceId);
    });
  }

  /** Sends exactly `commit` to a branch of the host, unless it is there already. Never forced: a host that has other commits refuses it. */
  async #push(space: UserSpace, workspaceId: string, { adapter, ask, path }: Place, branch: string, commit: string): Promise<void> {
    const git = this.#s.workspaceManager.git(space, workspaceId);
    let there: string | undefined;
    // The host does not have the branch yet, or git will say better what is wrong.
    try { there = (await adapter.commitOf(ask, path, branch)).commit; } catch (error) { if (!(error instanceof UserError)) throw error; }
    if (there === commit) return;
    if (there && !(await git.commitOf(there))) throw new UserError("conflict", movedOn);
    await git.remote("push", { branch, commit, signal: AbortSignal.timeout(longestAsk) });
  }

  async open(space: UserSpace, { workspaceId, conversationId, base, head, title, body, draft, workflows }: { workspaceId: string; conversationId?: string | undefined; base: string; head: string; title: string; body: string; draft: boolean; workflows?: string[] | undefined }): Promise<Pull> {
    const manager = this.#s.workspaceManager;
    manager.kind(space, workspaceId);
    const conversation = conversationId === undefined ? undefined : space.conversation(conversationId);
    if (conversation && conversation.workspaceId !== workspaceId) throw notFound("conversation");
    // Nothing of an incognito conversation is written down.
    const from = conversation && !space.incognitoConversations().some(({ id }) => id === conversation.id) ? conversation.id : null;
    return this.#step(workspaceId, "opening a pull request", async () => {
      const place = await this.#at(space, workspaceId), { adapter, ask, path, hostId } = place;
      if (manager.branch(space, workspaceId) !== head) throw new UserError("conflict", `Switch to the branch ${head} first.`);
      if (head === base) throw new UserError("invalid", "A pull request goes from one branch to another. Make a new branch for your changes first.");
      const defaultBranch = await adapter.defaultBranch(ask, path);
      if (head === defaultBranch) throw new UserError("refused", `This would push to ${head} itself. Make a new branch for your changes first.`);
      const commit = await needWorkflowsShown(this.#s, space, workspaceId, workflows);
      if (!commit) throw new UserError("invalid", "There is no commit yet.");
      await this.#push(space, workspaceId, place, head, commit);
      // One may be open from before, or from a try that was cut off after the host had it.
      const there = (await adapter.list(ask, path)).find((each) => each.head === head && each.base === base && !each.fromFork && each.state === "open");
      const { number } = there ?? (await adapter.open(ask, path, { base, head, title, body, draft }));
      const facts = await adapter.read(ask, path, number);
      manager.kind(space, workspaceId);
      return this.shown(space, this.#take(space, workspaceId, hostId, facts, from === null ? {} : { conversationId: from }));
    });
  }

  /** Why nothing can be pushed to this pull request from where the workspace stands now, or nothing. */
  pushBlock(space: UserSpace, { workspaceId, head, number, state, fromFork: isFork }: KeptPull): string | undefined {
    if (isFork) return fromFork;
    if (state !== "open") return "This pull request is not open any more.";
    return this.standsOn(space, { workspaceId, head, number }) ? undefined : "Switch to the branch of this pull request first.";
  }
  standsOn(space: UserSpace, { workspaceId, head, number }: Pick<KeptPull, "workspaceId" | "head" | "number">): boolean {
    const branch = this.#s.workspaceManager.branch(space, workspaceId);
    return branch === head || branch === `pull/${number}`;
  }
  /**
   * Each part looks first whether it is done already, so that a second try goes on where the first one stopped. `unasked`: the server does it for the
   * assistant. It is called right before the commit and right before the push, and throws when nobody may do that any more.
   */
  async push(space: UserSpace, id: string, { message, paths, workflows }: { message: string; paths: string[] | null; workflows?: string[] | undefined }, unasked?: () => void): Promise<Pull> {
    const { workspaceId } = this.kept(space, id);
    return this.#step(workspaceId, "pushing", async () => {
      const pull = this.kept(space, id), { head } = pull;
      const check = (): void => { const why = this.pushBlock(space, pull); if (why) throw new UserError("refused", why); unasked?.(); };
      check();
      const place = await this.#of(space, pull), { adapter, ask, path } = place;
      if (head === (await adapter.defaultBranch(ask, path))) throw new UserError("refused", `This would push to ${head} itself.`);
      if (paths) {
        const changed = new Set((await this.#s.workspaceManager.git(space, workspaceId).status()).map((file) => file.path));
        const left = paths.map(inside).filter((file) => changed.has(file));
        if (left.length && !message) throw new UserError("invalid", "Write what the commit is about.");
        check();
        if (left.length) await commitWork(this.#s, space, workspaceId, { message, paths: left, ...(unasked && { author: workAuthor(space) }) });
      }
      const commit = await needWorkflowsShown(this.#s, space, workspaceId, workflows);
      check();
      if (!commit) throw new UserError("invalid", "There is no commit yet.");
      await this.#push(space, workspaceId, place, head, commit);
      const after = this.kept(space, id);
      // Only the branch of its own is moved to what is known.
      this.keep(space, { ...after, known: this.#s.workspaceManager.branch(space, workspaceId) === `pull/${pull.number}` ? commit : after.known });
      return this.shown(space, await this.refresh(space, id));
    });
  }
  async reply(space: UserSpace, id: string, threadId: string | null, text: string): Promise<Pull> {
    const pull = this.kept(space, id), { adapter, ask, path } = await this.#of(space, pull);
    await adapter.reply(ask, path, pull.number, threadId, text);
    return this.shown(space, await this.refresh(space, id));
  }
  async merge(space: UserSpace, id: string, input: { headCommit: string; method: "merge" | "squash" | "rebase" }): Promise<Pull> {
    const pull = this.kept(space, id), { adapter, ask, path } = await this.#of(space, pull);
    await adapter.merge(ask, path, pull.number, input);
    return this.shown(space, await this.refresh(space, id));
  }
}

/** Kept for each server, because several can run in one process. */
const made = new WeakMap<UserSpaces, Pulls>();
export function pulls(services: Services): Pulls {
  const found = made.get(services.spaces) ?? new Pulls(services);
  made.set(services.spaces, found);
  return found;
}
