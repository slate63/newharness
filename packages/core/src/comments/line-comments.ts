import type { CommentTarget, LineComment } from "@newharness/protocol";
import { asSource, plainName, quoteOutside } from "../conversation/source.ts";
import type { ConversationStore, EventOf } from "../conversation/store.ts";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { textIn } from "../workspace/workspace.ts";

type Notice = EventOf<"notice">["body"];
/** `notice`: the hash of what the model was told when it was sent last. */
type Stored = { target: CommentTarget; text: string; notice?: string };
type FileNow = { hash: string; lines: string[] };

const mostDrafts = 50;
const mostTogether = 40_000;
/** As much of a file as a person can be shown. */
const largestFile = 5_000_000;
const label = /^comments:\d+$/;
/** Finds the notices among the events without reading each. */
const isOurs = "kind = 'notice' AND strpos(body, '\"label\":\"comments:') > 0";

export const isCommentsNotice = (event: { kind: string; body: unknown }): boolean => event.kind === "notice" && label.test((event.body as Notice).label);

/** The lines of a text. One from a browser can have lost the returns that a file has at the end of its lines. */
function linesOf(text: string): string[] {
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}
/** A quote can end with an empty line, which then is one of its lines. */
const quotedLines = ({ quote, from, to }: CommentTarget): string[] => { const lines = linesOf(quote); return quote.endsWith("\n") && lines.length <= to - from ? [...lines, ""] : lines; };

/** Every place, from 0, where these lines stand one after the other. Goes through the file once, however much the lines repeat themselves. */
export function placesOf(wanted: readonly string[], lines: readonly string[]): number[] {
  // For each length that fits so far, the longest shorter one that then fits too.
  const shorter = [0];
  for (let at = 1, fits = 0; at < wanted.length; at++) {
    while (fits > 0 && wanted[at] !== wanted[fits]) fits = shorter[fits - 1] as number;
    if (wanted[at] === wanted[fits]) fits++;
    shorter.push(fits);
  }
  const places: number[] = [];
  let fits = 0;
  for (const [at, line] of lines.entries()) {
    while (fits > 0 && line !== wanted[fits]) fits = shorter[fits - 1] as number;
    if (line === wanted[fits]) fits++;
    if (fits === wanted.length) { places.push(at - fits + 1); fits = shorter[fits - 1] as number; }
  }
  return places;
}

/** Where the lines stand now. `file` is undefined when it is gone, and null when it cannot be read. */
export function standsAt(target: CommentTarget, file: FileNow | null | undefined): { from: number; remark: string } {
  const { from } = target;
  if (file === null) return { from, remark: "The file cannot be read now, so these lines may have changed." };
  if (file && file.hash === target.hash) return { from, remark: "" };
  const places = file ? placesOf(quotedLines(target), file.lines).map((place) => place + 1) : [];
  const [first, ...others] = places;
  if (first === undefined) return { from, remark: "These lines are no longer in the file." };
  if (places.includes(from)) return { from, remark: "" };
  if (!others.length) return { from: first, remark: "" };
  return { from: others.reduce((nearest, place) => (Math.abs(place - from) < Math.abs(nearest - from) ? place : nearest), first), remark: "(may have moved)" };
}

/** What the model is told of one comment. The quoted lines are text from outside. */
function told({ target, text }: Stored, number: number, place: { from: number; remark: string }): string {
  const lines = quotedLines(target);
  const last = place.from + target.to - target.from;
  const which = `${target.kind !== "plan" && target.side === "old" ? "removed " : ""}${last === place.from ? `line ${place.from}` : `lines ${place.from} to ${last}`}`;
  const name = target.kind === "plan" ? "plan" : target.path;
  const moved = place.remark.startsWith("(");
  return [
    `${number}. ${target.kind === "plan" ? "Your plan" : plainName(name)}, ${which}${moved ? ` ${place.remark}` : ""}`,
    ...(place.remark && !moved ? [place.remark] : []),
    asSource(name, lines.map((line, index) => `${place.from + index}  ${line}`).join("\n")),
    `Comment: ${quoteOutside(text)}`,
  ].join("\n");
}

/** What people wrote about lines, for the assistant to act on. It waits here until it goes along with a message. */
export class LineComments {
  readonly #s: Pick<Services, "bus" | "engine" | "workspaces">;
  /** Comments that are being sent now, which can take many seconds. For everyone else they are sent. */
  readonly #claimed = new Set<string>();
  constructor(services: Pick<Services, "bus" | "engine" | "workspaces">) { this.#s = services; }

  list(space: UserSpace, conversationId: string): LineComment[] {
    const store = space.storeFor(conversationId);
    const messages = new Map<string, boolean>();
    return store.db.all("SELECT * FROM line_comments WHERE conversation_id = ? ORDER BY id", conversationId).map((row) => {
      const { target, text, notice = "" } = JSON.parse(String(row.body)) as Stored;
      const id = String(row.id);
      const eventId = row.event_id === null ? null : String(row.event_id);
      const key = `${eventId}:${notice}`;
      if (eventId !== null && !messages.has(key)) messages.set(key, this.#s.engine.isWaiting(space, conversationId, eventId) || inHistory(store, conversationId, eventId, notice));
      const sent = this.#claimed.has(id) || messages.get(key) === true;
      return { id, version: Number(row.version), conversationId, target, text, state: sent ? "sent" : "draft", eventId: sent ? eventId : null };
    });
  }
  #drafts(space: UserSpace, conversationId: string): LineComment[] { return this.list(space, conversationId).filter((comment) => comment.state === "draft"); }
  /** One that can still be changed. */
  #draft(space: UserSpace, conversationId: string, id: string): LineComment {
    const comment = this.list(space, conversationId).find((each) => each.id === id);
    if (!comment) throw notFound("comment");
    if (comment.state === "sent") throw new UserError("conflict", "This comment was sent already.");
    return comment;
  }

  save(space: UserSpace, conversationId: string, given: { id?: string | undefined; version?: number | undefined; target: CommentTarget; text: string }): LineComment {
    const { db } = space.storeFor(conversationId);
    const target = { ...given.target, path: given.target.kind === "plan" ? "" : given.target.path.replace(/^\/workspace\//, "") };
    if (target.kind !== "plan" && !target.path) throw new UserError("invalid", "Name the file that the comment is about.");
    if (target.to < target.from) throw new UserError("invalid", "The last line of a comment cannot stand before the first.");
    const body = JSON.stringify({ target, text: given.text } satisfies Stored);
    const id = given.id ?? newId();
    if (given.id === undefined) {
      if (this.#drafts(space, conversationId).length >= mostDrafts) throw new UserError("invalid", `There are ${mostDrafts} comments already. Send them first.`);
      db.run("INSERT INTO line_comments (id, version, hash, updated_at, conversation_id, event_id, body) VALUES (?, 1, ?, ?, ?, NULL, ?)", id, sha256(body), now(), conversationId, body);
    } else {
      if (this.#draft(space, conversationId, id).version !== given.version) throw new UserError("conflict", "This comment was changed on another device.");
      db.run("UPDATE line_comments SET version = version + 1, hash = ?, updated_at = ?, event_id = NULL, body = ? WHERE id = ?", sha256(body), now(), body, id);
    }
    this.#changed(space, conversationId);
    return this.#draft(space, conversationId, id);
  }
  /** Removes one, or with null all that are not sent. */
  remove(space: UserSpace, conversationId: string, id: string | null): void {
    const { db } = space.storeFor(conversationId);
    const drafts = id === null ? this.#drafts(space, conversationId) : [this.#draft(space, conversationId, id)];
    db.transaction(() => { for (const draft of drafts) db.run("DELETE FROM line_comments WHERE id = ?", draft.id); });
    if (drafts.length) this.#changed(space, conversationId);
  }

  /** Takes the drafts among the named ones for a message, in the order they are named. Until `release` nobody else can send, change or remove them. */
  claim(space: UserSpace, conversationId: string, named: readonly string[]): { ids: string[]; release: () => void } {
    const drafts = new Set(this.#drafts(space, conversationId).map((draft) => draft.id));
    const ids = [...new Set(named)].filter((id) => drafts.has(id));
    for (const id of ids) this.#claimed.add(id);
    const announce = () => { if (ids.length) this.#changed(space, conversationId); };
    announce();
    return { ids, release: () => { for (const id of ids) this.#claimed.delete(id); announce(); } };
  }

  /** What the model is told of these comments, with the numbers that the lines have now. */
  async notice(space: UserSpace, conversationId: string, ids: readonly string[]): Promise<Notice | undefined> {
    const all = new Map(this.list(space, conversationId).map((comment) => [comment.id, comment]));
    const comments = ids.flatMap((id) => all.get(id) ?? []);
    if (!comments.length) return undefined;
    if (comments.reduce((sum, { target, text }) => sum + target.quote.length + text.length, 0) > mostTogether) throw new UserError("invalid", "These comments are too long to send together. Send some of them first.");
    const files = new Map<string, FileNow | null | undefined>();
    const parts: string[] = [];
    for (const [index, comment] of comments.entries()) {
      const { target } = comment;
      let place = { from: target.from, remark: "" };
      // A plan does not change, and lines that were removed are not in the file.
      if (target.kind !== "plan" && target.side === "new") {
        if (!files.has(target.path)) files.set(target.path, await this.#file(space, conversationId, target.path));
        place = standsAt(target, files.get(target.path));
      }
      parts.push(told(comment, index + 1, place));
    }
    const { length } = comments;
    return { label: `comments:${length}`, text: `The user commented on ${length} ${length === 1 ? "place" : "places"}. Do what each comment asks. If one is unclear, ask before you change anything.\n${parts.join("\n")}` };
  }
  async #file(space: UserSpace, conversationId: string, path: string): Promise<FileNow | null | undefined> {
    const workspace = this.#s.workspaces.for(space, space.conversation(conversationId));
    try {
      const { text, hash } = textIn(path, await workspace.readBytes(path, largestFile));
      return { hash, lines: linesOf(text) };
    } catch (error) { return error instanceof UserError && error.code === "not-found" ? undefined : null; }
  }

  /**
   * Notes the message these go with, before it is delivered. Whether they were sent is then read from the history and from what waits, so a stop of the
   * server at any moment neither loses one nor sends it twice.
   */
  goWith(space: UserSpace, conversationId: string, ids: readonly string[], eventId: string, notice: Notice): void {
    const { db } = space.storeFor(conversationId);
    db.transaction(() => {
      for (const id of ids) {
        const row = db.get("SELECT body FROM line_comments WHERE id = ? AND conversation_id = ?", id, conversationId) as Row;
        db.run("UPDATE line_comments SET event_id = ?, body = ? WHERE id = ?", eventId, JSON.stringify({ ...(JSON.parse(String(row.body)) as Stored), notice: sha256(JSON.stringify(notice)) } satisfies Stored), id);
      }
    });
  }
  /** A message was taken back, and the comments that went with it are drafts again. */
  takenBack(space: UserSpace, conversationId: string, eventId: string): void {
    if (space.storeFor(conversationId).db.get("SELECT 1 AS one FROM line_comments WHERE conversation_id = ? AND event_id = ?", conversationId, eventId)) this.#changed(space, conversationId);
  }
  #changed(space: UserSpace, conversationId: string): void { this.#s.bus.toOpen(space.id, conversationId, { type: "comments.changed", conversationId }); }
}

/** Whether the message stands in the history and what the comments say after it. The two are written one after the other, so a stop can come between. */
function inHistory(store: ConversationStore, conversationId: string, eventId: string, notice: string): boolean {
  return store.db.get(
    `SELECT 1 AS one FROM events WHERE conversation_id = ? AND ${isOurs} AND seq > (SELECT seq FROM events WHERE id = ? AND conversation_id = ?) AND encode(sha256(convert_to(body, 'UTF8')), 'hex') = ? LIMIT 1`,
    conversationId, eventId, conversationId, notice) !== undefined;
}

/** "Answer again" begins below the message, on a branch without the comments that went with it. The model is given them there too. */
export function giveAgain(space: UserSpace, conversationId: string, append: (notice: Notice) => unknown): void {
  const store = space.storeFor(conversationId);
  const path = store.path(conversationId);
  const open = path.slice(path.findLastIndex((event) => event.kind === "assistant" || event.kind === "tool") + 1);
  const without = open.filter((event, index) => {
    if (event.kind !== "user") return false;
    const next = open.findIndex((other, at) => at > index && other.kind === "user");
    return !open.slice(index + 1, next < 0 ? undefined : next).some(isCommentsNotice);
  });
  if (!without.length) return;
  const notices = store.db.all(`SELECT id FROM events WHERE conversation_id = ? AND ${isOurs} ORDER BY seq`, conversationId).map((row) => store.event(conversationId, String(row.id)));
  const messageOf = (parentId: string | null): string | null => {
    const parent = parentId === null ? undefined : store.event(conversationId, parentId);
    return parent?.kind === "notice" ? messageOf(parent.parentId) : (parent?.id ?? null);
  };
  for (const message of without) {
    const notice = notices.find((event) => isCommentsNotice(event) && messageOf(event.parentId) === message.id);
    if (notice?.kind === "notice") append(notice.body);
  }
}

const known = new WeakMap<UserSpaces, LineComments>();
/** Those of this server. Several can run in one process. */
export function lineComments(services: Pick<Services, "spaces" | "bus" | "engine" | "workspaces">): LineComments {
  let comments = known.get(services.spaces);
  if (!comments) known.set(services.spaces, (comments = new LineComments(services)));
  return comments;
}
