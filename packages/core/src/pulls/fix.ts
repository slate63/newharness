import { mayHoldKey, type Pull } from "@newharness/protocol";
import { asSource } from "../conversation/source.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import { privateSources } from "../permissions/private-material.ts";
import { modeNotice, newConversation } from "../server/conversation-handlers.ts";
import type { Services } from "../server/services.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { workFiles } from "../workfiles/workfiles.ts";
import { changesWorkflows, runsOnHost, unpushedWorkflows } from "./commit.ts";
import type { KeptPull, Pulls } from "./pulls.ts";
import { forModel } from "./strangers.ts";
import { hasPassed, type PullWatch } from "./watch.ts";

/** A round of repairs that goes on without the person. `head`: the commit it began at. */
export type Round = { messageId: string; conversationId: string; at: string; head: string };
/** How often a check failed, and with which text the last times. */
export type Tries = Record<string, { rounds: number; same: number; text: string }>;

const mostChecks = 5, mostLines = 150, longestLine = 1000, longestLog = 30_000, longestRemark = 5000;
const mostRounds = 10, mostOfOne = 3, mostSame = 2;
const label = "pull:";
const words = {
  uncommitted: "This workspace has changes that are not committed. Commit them first.",
  elsewhere: "This workspace does not stand at the newest commit of the pull request. Switch to its branch and get the newest commits first.",
  unfinished: "The agent did not finish this round, so nothing was pushed.",
  person: "You changed files while the agent worked, so nothing was pushed. Look at the changes and push them yourself.",
  nothing: "The agent changed nothing, so nothing was pushed.",
  workflow: "This push changes a workflow, so it waits for you.",
  key: (path: string) => `The agent made a file that may hold a key: ${path}. Nothing was pushed. Look at it first.`,
  holds: (names: string[]) => `This work also holds ${names.slice(0, 3).join(", ")}, so nothing was pushed. Look at the changes and push them yourself.`,
  tried: (rounds: number) => `The agent tried ${rounds} ${rounds === 1 ? "time" : "times"} and the check still fails. Here is what it tried.`,
};
/** Why the repairs end, in the person's words. */
class Ended extends Error {}

const lastLines = (log: string): string => log.trimEnd().split("\n").slice(-mostLines).map((line) => line.slice(0, longestLine)).join("\n").slice(-longestLog);
/** What stays the same when the same failure comes again: without times, durations and numbers such as those of commits. */
const sameness = (text: string): string => sha256(text
  .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, "").replace(/\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b/g, "")
  .replace(/\b\d+(?:[.,]\d+)?\s?(?:ms|s|sec|seconds?|m|min|minutes?|h)\b/gi, "").replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{7,64}\b/gi, ""));

/** The names under which the conversations that were given something of a pull request hold it. */
const nameOf = ({ number, address }: Pick<Pull, "number" | "address">): string => `pull request #${number} at ${URL.parse(address)?.host ?? "a git host"}`;

/** Has failed checks and remarks worked on: with one click for each round, or for one pull request also without. */
export class PullFix {
  readonly #s: Services;
  readonly #pulls: Pulls;
  readonly #watch: PullWatch;
  /** What is being done for a pull request right now, one after the other. */
  readonly #steps = new Map<string, Promise<void>>();
  constructor(services: Services, kept: Pulls, watch: PullWatch) {
    this.#s = services;
    this.#pulls = kept;
    this.#watch = watch;
    kept.onTaken((space, _before, after) => { this.#consider(space, after.id); });
  }

  // ----- what a conversation holds -----

  #given(space: UserSpace, conversationId: string): string[] {
    return [...new Set(space.storeFor(conversationId).path(conversationId).flatMap((event) => (event.kind === "notice" && event.body.label.startsWith(label) ? [event.body.label.slice(label.length)] : [])))];
  }
  outsideText(space: UserSpace, conversationId: string): boolean { return this.#given(space, conversationId).length > 0; }
  privateText(space: UserSpace, conversationId: string): string[] {
    return this.#given(space, conversationId).map((id) => { try { return nameOf(this.#pulls.kept(space, id)); } catch { return "a pull request"; } });
  }

  // ----- one round -----

  /** The names of failed checks with the end of their logs, and the remarks the person chose, as text from outside. */
  async #material(space: UserSpace, pull: KeptPull, checkIds: readonly string[], commentIds: readonly string[]): Promise<{ text: string; failures: { name: string; text: string }[] }> {
    const parts: string[] = [], failures: { name: string; text: string }[] = [];
    for (const { id, name, log } of pull.checks.filter(({ id }) => checkIds.includes(id)).slice(0, mostChecks)) {
      const said = log ? lastLines(forModel((await this.#pulls.log(space, pull.id, id)) ?? "")) : "";
      failures.push({ name, text: sameness(said) });
      parts.push(asSource("failed check", `${forModel(name)}\n${said || "Its log can be read only at the git host."}`));
    }
    let number = 0;
    for (const { path, line, comments } of pull.threads) {
      for (const { id, author, text } of comments) {
        if (!commentIds.includes(id)) continue;
        const at = path ? `${forModel(path)}${line === null ? "" : `, line ${line}`}` : "on the whole";
        parts.push(asSource("remark", `${++number}. ${forModel(author)}, ${at}:\n${forModel(text).slice(0, longestRemark)}`));
      }
    }
    return { text: parts.join("\n"), failures };
  }
  #user(space: UserSpace) {
    const user = this.#s.accounts.users().find(({ id }) => id === space.id);
    if (!user) throw new UserError("not-found", "That account no longer exists.");
    return user;
  }
  /** The agent work this pull request belongs to, or a new one. */
  #conversation(space: UserSpace, pull: KeptPull): StoredConversation {
    if (pull.conversationId !== null && space.has(pull.conversationId)) {
      const found = space.conversation(pull.conversationId);
      if (found.kind === "agent" && found.workspaceId === pull.workspaceId && !found.parentId) return found;
    }
    const made = newConversation(this.#s, this.#user(space), space, { kind: "agent", workspaceId: pull.workspaceId, mode: "ask" });
    this.#s.engine.announce(space, made.id);
    return made;
  }
  async #send(space: UserSpace, pull: KeptPull, conversation: StoredConversation, hasChecks: boolean, material: string, eventId: string): Promise<void> {
    const text = hasChecks ? `Fix what failed on pull request #${pull.number}.` : `Answer these remarks on pull request #${pull.number}.`;
    await this.#s.engine.deliver(space, conversation.id, { text, attachments: [] }, { eventId, notices: [{ label: `${label}${pull.id}`, text: `From the git host, about pull request #${pull.number}:\n${material}` }] });
  }

  /** By a click. What comes of it the person looks at, commits and pushes. */
  async fix(space: UserSpace, id: string, checkIds: string[], commentIds: string[]): Promise<{ conversationId: string }> {
    const pull = this.#pulls.kept(space, id);
    if (pull.fixing?.alone) throw new UserError("conflict", "The agent works on this pull request by itself. Switch that off first.");
    if (!this.#pulls.standsOn(space, pull)) throw new UserError("refused", "Switch to the branch of this pull request first.");
    const { text, failures } = await this.#material(space, pull, checkIds, commentIds);
    if (!text) throw new UserError("invalid", "Choose a failed check or a remark.");
    const conversation = this.#conversation(space, pull);
    this.#pulls.keep(space, { ...this.#pulls.kept(space, id), conversationId: conversation.incognito ? null : conversation.id });
    await this.#send(space, pull, conversation, failures.length > 0, text, newId());
    return { conversationId: conversation.id };
  }

  // ----- without the person -----

  /** Only after the password. */
  setAlone(space: UserSpace, id: string, on: boolean): Pull {
    const pull = this.#pulls.kept(space, id);
    if (!on) return this.#pulls.shown(space, this.#pulls.keep(space, { ...pull, fixing: null, round: undefined, tries: undefined, triedAt: undefined }));
    const why = this.#pulls.pushBlock(space, pull);
    if (why) throw new UserError("refused", why);
    this.#pulls.keep(space, { ...pull, fixing: { alone: true, round: 0, ended: "" }, round: undefined, tries: {}, triedAt: undefined });
    this.#consider(space, id);
    return this.#pulls.shown(space, this.#pulls.kept(space, id));
  }
  /** After a start of the server, a round that was under way is over. */
  start(): void {
    for (const { id } of this.#s.accounts.users()) {
      const space = this.#s.spaces.get(id);
      for (const pull of this.#pulls.watched(space)) if (pull.round) this.#end(space, pull.id, words.unfinished);
    }
  }
  #end(space: UserSpace, id: string, ended: string): void {
    const pull = this.#pulls.kept(space, id);
    if (!pull.fixing?.alone) return;
    this.#watch.tell(space, this.#pulls.keep(space, { ...pull, fixing: { alone: false, round: pull.fixing.round, ended }, round: undefined, tries: undefined, triedAt: undefined }), "The agent stopped repairing.", ended);
  }
  /** Runs a step of the repairs. What ends them is said to the person, and anything unexpected ends them too. */
  #step(space: UserSpace, id: string, step: () => Promise<void>): void {
    const key = `${space.id} ${id}`;
    const done = (this.#steps.get(key) ?? Promise.resolve()).then(step).catch((error: unknown) => {
      if (!(error instanceof Ended || error instanceof UserError)) this.#s.config.log(`Repairing a pull request: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      this.#end(space, id, error instanceof Ended || error instanceof UserError ? error.message : words.unfinished);
    }).catch(() => { /* It is gone. */ }).finally(() => { if (this.#steps.get(key) === done) this.#steps.delete(key); });
    this.#steps.set(key, done);
  }

  /** Begins a round when something failed at a commit that no round has begun for. The checks that still run may fail too, so it waits for them. */
  #consider(space: UserSpace, id: string): void {
    const pull = this.#pulls.kept(space, id);
    if (!pull.fixing?.alone) return;
    if (pull.round) { if (!space.has(pull.round.conversationId)) this.#end(space, id, words.unfinished); return; }
    if (this.#steps.has(`${space.id} ${id}`)) return;
    if (hasPassed(pull)) { if (pull.tries && Object.keys(pull.tries).length) this.#pulls.keep(space, { ...pull, tries: {} }); return; }
    if (pull.state !== "open" || pull.triedAt === pull.headCommit || pull.checks.some(({ state }) => state === "running")) return;
    if (pull.checks.some(({ state }) => state === "failed")) this.#step(space, id, () => this.#begin(space, id));
  }
  async #begin(space: UserSpace, id: string): Promise<void> {
    const pull = this.#pulls.kept(space, id), git = this.#s.workspaceManager.git(space, pull.workspaceId);
    const { text, failures } = await this.#material(space, pull, pull.checks.filter(({ state }) => state === "failed").map((check) => check.id), []);
    const rounds = pull.fixing?.round ?? 0, tries: Tries = {};
    for (const { name, text: said } of failures) {
      const before = pull.tries?.[name], same = before?.text === said ? before.same + 1 : 1;
      if (before && (before.rounds >= mostOfOne || same > mostSame)) throw new Ended(words.tried(before.rounds));
      tries[name] = { rounds: (before?.rounds ?? 0) + 1, same, text: said };
    }
    if (rounds >= mostRounds) throw new Ended(words.tried(rounds));
    const block = this.#pulls.pushBlock(space, pull);
    if (block) throw new Ended(block);
    if ((await git.status()).length) throw new Ended(words.uncommitted);
    if ((await git.commitOf("HEAD")) !== pull.headCommit) throw new Ended(words.elsewhere);

    // It may have been switched off while the host and git were asked.
    if (!this.#pulls.kept(space, id).fixing?.alone) return;
    const conversation = this.#conversation(space, pull);
    if (conversation.incognito || this.#s.engine.isRunning(conversation.id) || this.#s.engine.hasWaiting(space, conversation.id)) throw new Ended(words.unfinished);
    this.#needNothingElse(space, pull, conversation.id);
    if (conversation.mode !== "accept-edits") {
      space.storeFor(conversation.id).update(conversation.id, { mode: "accept-edits" });
      this.#s.engine.append(space, conversation.id, "notice", modeNotice("accept-edits"));
      this.#s.engine.announce(space, conversation.id);
    }
    const messageId = newId();
    // Written down first, because the answer can be there before this goes on.
    this.#pulls.keep(space, {
      ...this.#pulls.kept(space, id), conversationId: conversation.id, fixing: { alone: true, round: rounds + 1, ended: "" }, round: { messageId, conversationId: conversation.id, at: now(), head: pull.headCommit },
      tries: { ...pull.tries, ...tries }, triedAt: pull.headCommit,
    });
    await this.#send(space, pull, conversation, true, text, messageId);
  }
  /** The conversation holds nothing of the person's own but the workspace and what this gave it. */
  #needNothingElse(space: UserSpace, pull: KeptPull, conversationId: string): void {
    const names = privateSources(this.#s, space, conversationId, { workspaceId: pull.workspaceId }).map(({ name }) => name).filter((name) => name !== nameOf(pull));
    if (names.length) throw new Ended(words.holds([...new Set(names)]));
  }

  /** At the end of every run. */
  settled(space: UserSpace, conversation: StoredConversation): void {
    for (const pull of this.#pulls.watched(space)) if (pull.round?.conversationId === conversation.id) this.#step(space, pull.id, () => this.#finish(space, pull.id));
  }
  /** What has to hold until the very moment of the commit and of the push. */
  #needOwnRound(space: UserSpace, id: string, round: Round): KeptPull {
    const pull = this.#pulls.kept(space, id), { conversationId, messageId, at } = round, { engine } = this.#s;
    if (!pull.fixing?.alone || pull.round?.messageId !== messageId || !space.has(conversationId)) throw new Ended(words.unfinished);
    const path = space.storeFor(conversationId).path(conversationId);
    const answer = path.findLast((event) => event.kind === "assistant"), asked = path.findLast((event) => event.kind === "user");
    const isDone = answer?.kind === "assistant" && (answer.body.finish === "stop" || answer.body.finish === "length");
    if (!isDone || asked?.id !== messageId || engine.isRunning(conversationId) || engine.hasWaiting(space, conversationId)) throw new Ended(words.unfinished);
    if (workFiles(this.#s).byPerson(space, pull.workspaceId, at).length) throw new Ended(words.person);
    this.#needNothingElse(space, pull, conversationId);
    return pull;
  }
  async #finish(space: UserSpace, id: string): Promise<void> {
    const { round } = this.#pulls.kept(space, id);
    if (!round) return;
    const pull = this.#needOwnRound(space, id, round), git = this.#s.workspaceManager.git(space, pull.workspaceId);
    const block = this.#pulls.pushBlock(space, pull);
    if (block) throw new Ended(block);
    const changed = await git.status(), head = await git.commitOf("HEAD");
    // An agent with commands can commit by itself.
    const committed = head && head !== round.head ? await git.diff(round.head, "HEAD") : [];
    const all = [...changed.map(({ path, state }) => ({ path, isNew: state === "new" })), ...committed.map(({ path, status }) => ({ path, isNew: status === "added" }))];
    if (!all.length) throw new Ended(words.nothing);
    const key = all.find(({ path, isNew }) => isNew && mayHoldKey(path));
    if (key) throw new Ended(words.key(key.path));
    if (all.some(({ path }) => runsOnHost(path)) || (await unpushedWorkflows(this.#s, space, pull.workspaceId)).length) throw new Ended(words.workflow);
    const names = pull.checks.filter(({ state }) => state === "failed").map(({ name }) => name.replace(/\s+/g, " ")).join(", ");
    try {
      await this.#pulls.push(space, id, { message: `Fix ${names || "what failed"}`.slice(0, 200), paths: changed.length ? changed.map(({ path }) => path) : null }, () => { this.#needOwnRound(space, id, round); });
    } catch (error) { throw error instanceof UserError && error.message === changesWorkflows ? new Ended(words.workflow) : error; }
    this.#pulls.keep(space, { ...this.#pulls.kept(space, id), round: undefined });
    // The checks of the new commit may have ended already.
    setImmediate(() => { try { this.#consider(space, id); } catch { /* It is gone. */ } });
  }
}
