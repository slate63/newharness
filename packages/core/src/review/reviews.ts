import type { Finding, ModelRef, Review, ReviewSubject } from "@newharness/protocol";
import { ModelError } from "@newharness/runtime";
import { estimateTokens } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import { windowOf, windowSizes } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import { pulls } from "../pulls/pulls.ts";
import type { Services } from "../server/services.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { type Claim, joinClaims, lower, placeOf } from "./check.ts";
import { collect, tooMany } from "./collect.ts";
import { type AtModel, claimsOn, questionsOf, secondLook } from "./passes.ts";
import { leftOut, type Piece, piecesOf } from "./pieces.ts";

type StoredFinding = Claim & {
  id: string; path: string; state: Finding["state"]; proposal: Finding["proposal"];
  /** The second look did not agree, so it stays aside however few there are. */
  isDoubted: boolean;
  /** The person took it out from those set aside. */
  isWanted?: true;
};
type StoredReview = {
  of: ReviewSubject; depth: Review["depth"]; wish: string; why: string; leftOut: string[]; notReviewed: string[]; pieces: Piece[];
  /** So many pieces from the first are done. */
  done: number;
  /** Of each reviewed file, when it was reviewed. */
  hashes: Record<string, string>;
  /** The branch the workspace stood on, for a review of a branch. */
  branch?: string;
  /** The commit whose files were read, for a pull request. */
  commit?: string;
};
export type KeptReview = StoredReview & { id: string; version: number; workspaceId: string; conversationId: string | null; state: Review["state"]; createdAt: string };
type Run = { id: string; abort: AbortController };

const mostLines = 3000, mostShown = 20, mostKept = 100, keptDays = 90, day = 86_400_000;
const pieceTokens = 3000, leastTokens = 500;
const mostPlaces = 5, linesOfPlace = 10, mostHits = 40;
const rank = { high: 0, medium: 1, low: 2 };
const noAnswer = "The model did not answer. Go on when it is back.";
const isOver = (state: Review["state"]): boolean => state !== "waiting" && state !== "running";

/**
 * Reviews of changes. The server cuts a change into small pieces, asks a few fixed questions about each, and checks by itself whether an answer is about
 * something that is there: a model that is given the whole change finds much less, and invents more.
 */
export class Reviews {
  readonly #s: Services;
  /** By person: one runs, the others wait. */
  readonly #runs = new Map<string, Run>();
  #isClosed = false;
  constructor(services: Services) {
    this.#s = services;
    services.workspaceManager.onDelete(async (space, workspaceId) => {
      const run = this.#runs.get(space.id);
      if (run && this.kept(space, run.id).workspaceId === workspaceId) run.abort.abort();
      space.db.run("DELETE FROM reviews WHERE workspace_id = ?", workspaceId);
    });
  }

  // ----- what is kept -----

  #read(row: Record<string, unknown>): KeptReview {
    return {
      ...(JSON.parse(String(row.body)) as StoredReview), id: String(row.id), version: Number(row.version), workspaceId: String(row.workspace_id), conversationId: row.conversation_id === null ? null : String(row.conversation_id),
      state: String(row.state) as Review["state"], createdAt: String(row.created_at),
    };
  }
  /** One of this person's, or it is not there. */
  kept(space: UserSpace, id: string): KeptReview {
    const row = space.db.get("SELECT * FROM reviews WHERE id = ?", id);
    if (!row) throw notFound("review");
    return this.#read(row);
  }
  findings(space: UserSpace, id: string): StoredFinding[] {
    return space.db.all("SELECT * FROM review_findings WHERE review_id = ? ORDER BY place", id).map((row) => ({ ...(JSON.parse(String(row.body)) as Omit<StoredFinding, "id" | "state">), id: String(row.id), state: String(row.state) as Finding["state"] }));
  }
  finding(space: UserSpace, id: string, findingId: string): StoredFinding {
    const found = this.findings(space, id).find((each) => each.id === findingId);
    if (!found) throw notFound("finding");
    return found;
  }
  #write(space: UserSpace, id: string, change: Partial<StoredReview> & { state?: Review["state"] }): KeptReview {
    const { id: _id, version: _version, workspaceId: _workspaceId, conversationId: _conversationId, state, createdAt: _createdAt, ...stored } = { ...this.kept(space, id), ...change };
    const body = JSON.stringify(stored);
    space.db.run("UPDATE reviews SET version = version + 1, hash = ?, updated_at = ?, state = ?, body = ? WHERE id = ?", sha256(state + body), now(), state, body, id);
    return this.tell(space, id);
  }
  tell(space: UserSpace, id: string): KeptReview {
    const review = this.kept(space, id);
    this.#s.bus.toUser(space.id, { type: "review.changed", id, state: review.state, done: review.done, total: review.pieces.length });
    return review;
  }
  /** Writes the findings in their order: the most serious first, and what is beyond the twentieth is set aside. */
  #arrange(space: UserSpace, id: string, findings: StoredFinding[]): void {
    const sorted = findings.toSorted((a, b) => rank[a.seriousness] - rank[b.seriousness] || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
    let shown = 0;
    space.db.transaction(() => {
      space.db.run("DELETE FROM review_findings WHERE review_id = ?", id);
      for (const [place, { id: findingId, state: before, ...body }] of sorted.entries()) {
        const isDecided = before !== "open" && before !== "set-aside";
        const state = isDecided || body.isWanted ? before : !body.isDoubted && shown < mostShown ? "open" : "set-aside";
        if (state === "open") shown++;
        space.db.run("INSERT INTO review_findings (id, review_id, place, state, body) VALUES (?, ?, ?, ?, ?)", findingId, id, place, state, JSON.stringify(body));
      }
    });
  }
  /** Changes one finding, and tells the person's pages. */
  change(space: UserSpace, id: string, findingId: string, change: Partial<Pick<StoredFinding, "state" | "proposal" | "isWanted">>): void {
    const { id: _id, state, ...body } = { ...this.finding(space, id, findingId), ...change };
    space.db.run("UPDATE review_findings SET state = ?, body = ? WHERE id = ? AND review_id = ?", state, JSON.stringify(body), findingId, id);
    this.#write(space, id, {});
  }

  #summary({ id, version, workspaceId, conversationId, of, depth, state, why, done, pieces, leftOut: out, notReviewed, createdAt }: KeptReview): Omit<Review, "findings"> {
    return { id, version, workspaceId, conversationId, of, depth, state, why, done, total: pieces.length, leftOut: out, notReviewed, createdAt };
  }
  async get(space: UserSpace, id: string): Promise<Review> {
    const review = this.kept(space, id), found = this.findings(space, id), stale = new Map<string, boolean>();
    for (const path of new Set(found.map((each) => each.path))) stale.set(path, (await this.hashNow(space, review.workspaceId, path)) !== review.hashes[path]);
    return { ...this.#summary(review), findings: found.map(({ isDoubted: _isDoubted, isWanted: _isWanted, ...finding }) => ({ ...finding, stale: finding.state !== "applied" && (stale.get(finding.path) ?? false) })) };
  }
  /** Null when it is not there or cannot be read. */
  async hashNow(space: UserSpace, workspaceId: string, path: string): Promise<string | null> {
    return this.#s.workspaceManager.filesFor(space, workspaceId, "person").hash(path).catch(() => null);
  }
  list(space: UserSpace, workspaceId: string): Omit<Review, "findings">[] {
    this.#s.workspaceManager.kind(space, workspaceId);
    return space.db.all("SELECT * FROM reviews WHERE workspace_id = ? ORDER BY created_at DESC, id DESC", workspaceId).map((row) => this.#summary(this.#read(row)));
  }
  /** The oldest go first, and none that is at work. */
  forgetOld(space: UserSpace): void {
    const over = space.db.all("SELECT id, state, created_at FROM reviews ORDER BY created_at DESC, id DESC").filter((row, place) => place >= mostKept || Date.now() - Date.parse(String(row.created_at)) > keptDays * day);
    for (const { id, state } of over) if (isOver(String(state) as Review["state"])) space.db.run("DELETE FROM reviews WHERE id = ?", String(id));
  }

  // ----- what the person does -----

  #modelFor(space: UserSpace, conversationId: string | null): ModelRef {
    const ref = conversationId !== null && space.has(conversationId) ? this.#s.engine.shownModel(space, conversationId) : this.#s.connections.roles().main;
    if (!ref) throw new UserError("unavailable", "Choose a main model first.");
    return ref;
  }
  async start(space: UserSpace, input: { workspaceId: string; conversationId?: string | undefined; of: ReviewSubject; depth: Review["depth"]; only?: string[] | undefined; wish?: string | undefined }): Promise<Review> {
    const { workspaceId, of, depth, only, wish = "" } = input, conversationId = input.conversationId ?? (of.kind === "changes" ? of.conversationId : null);
    if (conversationId !== null) {
      const conversation = space.conversation(conversationId);
      if (conversation.incognito) throw new UserError("invalid", "A review is kept, so it cannot start from an incognito conversation.");
      if (conversation.workspaceId !== workspaceId) throw notFound("conversation");
    }
    const { connections } = this.#s, model = await connections.resolve(space.id, this.#modelFor(space, conversationId)), size = await connections.learnContextSize(space.id, model);
    const tokens = Math.min(pieceTokens, Math.floor(windowOf(windowSizes.chat, { size, maximum: connections.lengthOf(space.id, model.ref)?.maximum }) / 4));
    if (tokens < leastTokens) throw new UserError("invalid", "This model's window is too small for a review.");

    const { files: all, ...from } = await collect(this.#s, space, workspaceId, of, { only, mostLines }), files = only ? all.filter(({ path }) => only.includes(path)) : all;
    const out: string[] = [], pieces: Piece[] = [], notReviewed: string[] = [], hashes: Record<string, string> = {};
    let lines = 0;
    const read = files.filter((file) => {
      const why = file.after === null && file.before !== null ? "deleted" : leftOut(file);
      if (why) out.push(`${file.path} (${why})`); else lines += file.lines;
      return !why;
    });
    if (lines > mostLines) throw tooMany(lines);
    for (const file of read) {
      const found = piecesOf(file, { tokens });
      if (found.length && file.hash !== null) hashes[file.path] = file.hash;
      pieces.push(...found);
    }
    if (!pieces.length) throw new UserError("invalid", "There are no changes to review.");
    const id = newId(), at = now(), body = JSON.stringify({ of, depth, wish, why: "", leftOut: out, notReviewed, pieces, done: 0, hashes, ...from } satisfies StoredReview);
    space.db.run(
      "INSERT INTO reviews (id, version, hash, updated_at, created_at, workspace_id, conversation_id, state, body) VALUES (?, 1, ?, ?, ?, ?, ?, 'waiting', ?)", id, sha256(body), at, at, workspaceId, conversationId, body,
    );
    this.forgetOld(space);
    this.#next(space);
    return this.get(space, id);
  }
  async stop(space: UserSpace, id: string): Promise<Review> {
    if (!isOver(this.kept(space, id).state)) {
      this.#write(space, id, { state: "stopped", why: "" });
      const run = this.#runs.get(space.id);
      if (run?.id === id) run.abort.abort();
    }
    return this.get(space, id);
  }
  async goOn(space: UserSpace, id: string): Promise<Review> {
    const { state, done, pieces } = this.kept(space, id);
    if (isOver(state) && done < pieces.length) { this.#write(space, id, { state: "waiting", why: "" }); this.#next(space); }
    return this.get(space, id);
  }
  decide(space: UserSpace, id: string, findingId: string, state: "open" | "dismissed"): Promise<Review> {
    const finding = this.finding(space, id, findingId);
    if (finding.state === "applied" || finding.state === "posted") throw new UserError("conflict", "This finding is done with.");
    this.change(space, id, findingId, state === "open" ? { state, isWanted: true } : { state });
    return this.get(space, id);
  }

  // ----- the work -----

  /** Requests to the model of the conversation, or else to the main one. */
  atModel(space: UserSpace, conversationId: string | null, signal: AbortSignal): AtModel {
    return async (work) => {
      const model = await this.#s.connections.resolve(space.id, this.#modelFor(space, conversationId)), result: { value?: Awaited<ReturnType<typeof work>> } = {};
      await this.#s.engine.withModel(model, space, signal, async () => { result.value = await work(model, signal); }, priority.job);
      signal.throwIfAborted();
      return result.value as Awaited<ReturnType<typeof work>>;
    };
  }
  /** Refuses when the workspace does not hold what was reviewed. What was reviewed as it lay here may have changed: then a repair is made for the file as it is. */
  async needSame(space: UserSpace, id: string, path: string): Promise<void> {
    const { of, workspaceId, hashes, branch } = this.kept(space, id);
    if (of.kind === "changes" || of.kind === "files" || (await this.hashNow(space, workspaceId, path)) === hashes[path]) return;
    if (of.kind === "branch" && this.#s.workspaceManager.branch(space, workspaceId) !== branch) throw new UserError("conflict", "Switch to this branch first.");
    if (of.kind === "pull" && !pulls(this.#s).standsOn(space, pulls(this.#s).kept(space, of.pullId))) throw new UserError("conflict", "Check out this pull request first.");
    throw new UserError("conflict", "This file has changed since it was reviewed.");
  }

  /** After a start of the server nothing goes on by itself. */
  begin(): void {
    for (const { id } of this.#s.accounts.users()) {
      const space = this.#s.spaces.get(id);
      for (const row of space.db.all("SELECT id FROM reviews WHERE state IN ('waiting', 'running')")) this.#write(space, String(row.id), { state: "stopped", why: "The server was started again." });
    }
  }
  close(): void { this.#isClosed = true; for (const { abort } of this.#runs.values()) abort.abort(); }
  leave(userId: string): void { this.#runs.get(userId)?.abort.abort(); }

  /** Starts the one that waited longest, when none runs. */
  #next(space: UserSpace): void {
    if (this.#isClosed || this.#runs.has(space.id)) return;
    const row = space.db.get("SELECT id FROM reviews WHERE state = 'waiting' ORDER BY updated_at, id LIMIT 1");
    if (!row) return;
    const run: Run = { id: String(row.id), abort: new AbortController() };
    this.#runs.set(space.id, run);
    void this.#work(space, run).catch((error: unknown) => {
      if (run.abort.signal.aborted) return;
      const isKnown = error instanceof ModelError || error instanceof UserError;
      if (!isKnown) this.#s.config.log(`A review: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      this.#write(space, run.id, { state: "failed", why: error instanceof UserError && error.code !== "unavailable" ? error.message : noAnswer });
    }).catch(() => { /* It is gone. */ }).finally(() => {
      this.#runs.delete(space.id);
      // The person may be gone too.
      try { this.#next(space); } catch { /* Nothing of theirs is left. */ }
    });
  }
  async #work(space: UserSpace, { id, abort: { signal } }: Run): Promise<void> {
    const { pieces, depth, wish, workspaceId, conversationId } = this.#write(space, id, { state: "running" });
    const atModel = this.atModel(space, conversationId, signal);
    for (let at = this.kept(space, id).done; at < pieces.length; at++) {
      const piece = pieces[at] as Piece;
      const { claims, isWhole } = await this.#ask(space, workspaceId, piece, { depth, wish, atModel, signal });
      const before = this.findings(space, id).filter((finding) => finding.path === piece.path);
      // Pieces overlap, so another one may have led to the same.
      const fresh = joinClaims([...before, ...claims]).filter((claim) => !before.some((other) => other === claim));
      const looked: StoredFinding[] = [];
      for (const claim of fresh) {
        const verdict = await secondLook(atModel, piece, claim), step = verdict === "unsure" ? lower(claim.seriousness) : claim.seriousness;
        looked.push({ ...claim, id: newId(), path: piece.path, proposal: null, state: "open", seriousness: step === "set-aside" ? "low" : step, isDoubted: verdict === "wrong" || step === "set-aside" });
      }
      signal.throwIfAborted();
      const all = this.findings(space, id), agreed = looked.filter(({ isDoubted }) => !isDoubted);
      const joined = new Set<Claim>(joinClaims([...all.filter(({ path }) => path === piece.path), ...agreed]));
      // Where the person decided already, that stays.
      const kept = all.filter((finding) => finding.path !== piece.path || joined.has(finding) || !["open", "set-aside"].includes(finding.state));
      this.#arrange(space, id, [...kept, ...looked.filter((finding) => finding.isDoubted || joined.has(finding))]);
      const { notReviewed } = this.kept(space, id);
      this.#write(space, id, { done: at + 1, ...(isWhole ? {} : { notReviewed: [...notReviewed, `${piece.path}, lines ${piece.from} to ${piece.to}`] }) });
    }
    this.#write(space, id, { state: "done" });
  }
  /** The claims about a piece that are about something which is there. */
  async #ask(space: UserSpace, workspaceId: string, piece: Piece, { depth, wish, atModel, signal }: { depth: Review["depth"]; wish: string; atModel: AtModel; signal: AbortSignal }): Promise<{ claims: Claim[]; isWhole: boolean }> {
    // One line can be longer than all that a piece may hold.
    if (estimateTokens(piece.text) > pieceTokens * 1.5) return { claims: [], isWhole: false };
    const claims: Claim[] = [];
    let isWhole = true;
    for (const question of questionsOf(depth)) {
      const places = question === "callers" ? await this.#placesOf(space, workspaceId, piece, signal) : [];
      const found = await claimsOn(atModel, piece, question, places, wish);
      if (!found) { isWhole = false; continue; }
      for (const claim of found) { const line = placeOf(claim, piece); if (line !== undefined) claims.push({ ...claim, line }); }
    }
    return { claims: joinClaims(claims), isWhole };
  }
  /** Where else the names are used that the piece changed. */
  async #placesOf(space: UserSpace, workspaceId: string, { path, from, to, names }: Piece, signal: AbortSignal): Promise<{ path: string; text: string }[]> {
    if (!names.length) return [];
    const files = this.#s.workspaceManager.files(space, workspaceId), places: { path: string; text: string }[] = [], seen = new Map<string, number[]>();
    const pattern = `(^|[^A-Za-z0-9_$])(${names.map((name) => name.replaceAll("$", "[$]")).join("|")})([^A-Za-z0-9_$]|$)`;
    try {
      for (const hit of (await files.search("content", pattern, undefined, mostHits, signal)).hits) {
        const [, at = "", number = ""] = /^(.*?):(\d+):/.exec(hit) ?? [], line = Number(number);
        if (!at || (at === path && line >= from && line <= to) || seen.get(at)?.some((other) => Math.abs(other - line) < linesOfPlace)) continue;
        seen.set(at, [...(seen.get(at) ?? []), line]);
        const lines = (await files.readText(at)).text.split("\n"), first = Math.max(1, line - linesOfPlace / 2);
        places.push({ path: at, text: lines.slice(first - 1, first - 1 + linesOfPlace).map((text, n) => `${first + n}   ${text.slice(0, 300)}`).join("\n") });
        if (places.length === mostPlaces) break;
      }
    } catch (error) { if (signal.aborted) throw error; /* The question is asked without them. */ }
    return places;
  }
}

/** Kept for each server, because several can run in one process. */
const made = new WeakMap<UserSpaces, Reviews>();
export function reviews(services: Services): Reviews {
  const there = made.get(services.spaces) ?? new Reviews(services);
  made.set(services.spaces, there);
  return there;
}
