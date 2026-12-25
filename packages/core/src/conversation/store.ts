import type { Attachment, ContextItem, Conversation, ConversationEvent, ModelRef, SearchHit } from "@newharness/protocol";
import type { ReasoningEffort, Sampling, ToolDefinition } from "@newharness/runtime";
import { notFound } from "../errors.ts";
import type { Helper } from "../helpers/kinds.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { excerpt, fold, queryWord, unfoldedPlace, wordSet, wordsOf } from "../storage/words.ts";

export type EventKind = ConversationEvent["kind"];
export type EventOf<K extends EventKind> = Extract<ConversationEvent, { kind: K }>;
export type StoredConversation = Omit<Conversation, "activity" | "commands" | "goal"> & {
  /** One-time consents given in this conversation, such as running commands in a chat's folder. */
  consents: string[];
  /** Skills still listed but no longer carried across a compaction. */
  retiredSkills: string[];
  /** Set on a helper's conversation: hidden, and removed when the helper is done. */
  parentId: string | null;
  /** Which kind of helper it is and what it may change. Absent on older ones. */
  helper: Helper | null;
  /** The summary of the chat this agent conversation continues. */
  seed: string;
  /** Names of files that count as read whatever becomes of them: read before they were taken away or left behind by a fork, or there while a skill ran its commands. Absent when there are none. */
  filesRead?: string[];
  /** Attached pictures that a model program did not accept. None that has not had them yet is sent them again. */
  refusedPictures: string[];
  /** Messages at which no snapshot of the workspace could be taken, and why. Only the newest. */
  missedSnapshots: { eventId: string; missed: "too-large" | "failed"; reason: string }[];
  /** Its commands reach no host, whatever the workspace allows. Set when it is made, and never taken away. Asked with `hostsClosed` in `closed-hosts.ts`. */
  hostsClosed?: boolean;
  /** The person wrote here in a browser, after it was begun for them. Asked with `present` in `starts/present.ts`. */
  attended?: boolean;
  /** It wants a copy of its workspace for itself and has none yet. Its work waits until there is one. */
  ownCopy?: boolean | undefined;
  /** Set on the one that holds the items of the library. It is never shown as a conversation. */
  shelf?: boolean;
};

/** Exactly what the model is sent ahead of the history. Written once and never changed. */
export type PrefixBody = {
  system: string;
  tools: ToolDefinition[];
  /** Memories, project notes and reference files; sent as the first message after the prefix. */
  background: string;
  sampling: Sampling;
  resendReasoning: boolean;
  /** Whether the model can be shown pictures. Absent on older ones, whose history is sent as it always was. */
  vision?: boolean;
  /** The model can neither call tools nor write commands, so earlier calls and their results are sent as text. Absent when not. */
  describeCalls?: boolean;
  /** Tokens granted: the size asked for, or the backend's own if smaller. */
  window: number;
  askedWindow: number;
  effort: ReasoningEffort;
  /** `items`: what the part lists by name, such as each memory. `projectId`: whose reference files it holds. Absent on older ones. */
  parts: { name: string; tokens: number; items?: ContextItem[]; projectId?: string }[];
  /** The prefix event whose following history this one keeps. Absent: history starts at this event. */
  since?: string;
  /** The user messages still being answered when everything before was compacted. They are sent again as written, files included. One id on older ones. */
  carries?: string | string[];
  /** It was built with text the person did not write. Absent when not, and on older ones. */
  outside?: boolean;
  /** Where commands ran when it was built: `sandbox`, `built-in`, `none` or `runner:` and the id of the computer. Absent on older ones. */
  commandsFrom?: string;
  /** Changes when the user edits instructions, so the next message starts a new prefix. */
  instructionsHash: string;
};

type Body = Pick<Conversation, "kind" | "pinned" | "incognito" | "workspaceId" | "model" | "nextModel" | "window" | "effort" | "mode" | "instructions" | "skills" | "web" | "webText" | "fromJob" | "unread"> & Pick<StoredConversation, "consents" | "retiredSkills" | "parentId" | "helper" | "seed" | "filesRead" | "refusedPictures" | "missedSnapshots" | "hostsClosed" | "shelf">;
type NewBody = Omit<Body, "nextModel" | "skills" | "consents" | "retiredSkills" | "parentId" | "helper" | "seed" | "refusedPictures" | "missedSnapshots"> & { nextModel?: ModelRef | null; parentId?: string; helper?: Helper | null; seed?: string };

/** What an older conversation, or a new one that says nothing of it, has. */
const unset = () => ({ nextModel: null, skills: [], consents: [], retiredSkills: [], parentId: null, helper: null, seed: "", refusedPictures: [], missedSnapshots: [] });
/** A conversation as `create` would make it, that is written nowhere. */
export function unwritten({ title = "", ...input }: Parameters<ConversationStore["create"]>[0]): StoredConversation {
  const at = now();
  return { ...unset(), ...input, id: newId(), version: 1, title, archived: false, createdAt: at, updatedAt: at };
}

/** How many conversations a store remembers the loaded branch of. Work with its helpers fits. */
const branchesKept = 8;
/** This many new events are fetched one by one. Beyond that the whole branch is loaded in one go. */
const fetchedSingly = 24;

function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(frozen); }
  return value;
}

/** One person's conversations. Every method is scoped to the database it was given, which holds nobody else's data. */
export class ConversationStore {
  readonly #db: Database;
  /**
   * The branch of each conversation that was loaded last, the most recently used one at the end. One step of a model asks for it
   * dozens of times. An event never changes once written, so only those that came after must be fetched.
   */
  readonly #branches = new Map<string, readonly ConversationEvent[]>();
  constructor(db: Database) { this.#db = db; }
  /** For the tables other features keep beside a conversation. */
  get db(): Database { return this.#db; }

  #conversation(row: Row): StoredConversation {
    return {
      ...unset(), ...(JSON.parse(String(row.body)) as NewBody), id: String(row.id), version: Number(row.version), title: String(row.title), archived: row.archived === 1,
      projectId: row.project_id === null ? null : String(row.project_id), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    };
  }
  #event(row: Row): ConversationEvent {
    return {
      id: String(row.id), conversationId: String(row.conversation_id), seq: Number(row.seq), parentId: row.parent_id === null ? null : String(row.parent_id),
      at: String(row.at), kind: String(row.kind), body: JSON.parse(String(row.body)) as unknown,
    } as ConversationEvent;
  }

  create(input: NewBody & { title?: string; projectId: string | null }, id = newId()): StoredConversation {
    const { title = "", projectId, ...body } = input;
    const at = now();
    const text = JSON.stringify(body);
    this.#db.run("INSERT INTO conversations (id, version, hash, updated_at, created_at, title, project_id, body) VALUES (?, 1, ?, ?, ?, ?, ?, ?)", id, sha256(title + text), at, at, title, projectId, text);
    return this.get(id);
  }
  get(id: string): StoredConversation {
    const row = this.#db.get("SELECT * FROM conversations WHERE id = ?", id);
    if (!row) throw notFound("conversation");
    return this.#conversation(row);
  }
  has(id: string): boolean { return this.#db.get("SELECT 1 AS one FROM conversations WHERE id = ?", id) !== undefined; }
  list(filter: { archived?: boolean | undefined; projectId?: string | null | undefined } = {}): StoredConversation[] {
    const rows = this.#db.all("SELECT * FROM conversations WHERE archived = ? ORDER BY updated_at DESC", filter.archived ? 1 : 0);
    return rows.map((row) => this.#conversation(row)).filter((entry) => !entry.parentId && !entry.shelf).filter((entry) => filter.projectId === undefined || entry.projectId === filter.projectId);
  }
  all(): StoredConversation[] { return this.#db.all("SELECT * FROM conversations ORDER BY created_at").map((row) => this.#conversation(row)); }

  update(id: string, change: Partial<Omit<StoredConversation, "id" | "version" | "createdAt" | "updatedAt">>, touch = false): StoredConversation {
    const { title, archived, projectId, id: _id, version, createdAt: _createdAt, updatedAt, ...body } = { ...this.get(id), ...change };
    const text = JSON.stringify(body);
    this.#db.run("UPDATE conversations SET version = ?, hash = ?, updated_at = ?, title = ?, archived = ?, project_id = ?, body = ? WHERE id = ?",
      version + 1, sha256(title + text), touch ? now() : updatedAt, title, archived ? 1 : 0, projectId, text, id);
    if (change.title !== undefined) this.#index(id, null, title);
    return this.get(id);
  }
  delete(id: string): void {
    this.#branches.delete(id);
    if (!this.#db.run("DELETE FROM conversations WHERE id = ?", id)) throw notFound("conversation");
  }

  head(id: string): string | null { return (this.#db.get("SELECT head FROM conversations WHERE id = ?", id)?.head as string | null | undefined) ?? null; }
  setHead(id: string, eventId: string | null): void {
    if (eventId !== null) this.event(id, eventId);
    this.#db.run("UPDATE conversations SET head = ? WHERE id = ?", eventId, id);
  }
  event(conversationId: string, eventId: string): ConversationEvent {
    const row = this.#db.get("SELECT * FROM events WHERE id = ? AND conversation_id = ?", eventId, conversationId);
    if (!row) throw notFound("message");
    return this.#event(row);
  }
  events(id: string, afterSeq = -1): ConversationEvent[] {
    return this.#db.all("SELECT * FROM events WHERE conversation_id = ? AND seq > ? ORDER BY seq", id, afterSeq).map((row) => this.#event(row));
  }

  /** Adds to the end of the current branch and moves the head there. */
  append<K extends EventKind>(conversationId: string, kind: K, body: EventOf<K>["body"], prefix?: PrefixBody, id = newId()): EventOf<K> {
    // The same id may have been written before and taken back.
    if (this.#branches.get(conversationId)?.some((event) => event.id === id)) this.#branches.delete(conversationId);
    return this.#db.transaction(() => {
      const seq = Number(this.#db.get("SELECT coalesce(max(seq), -1) + 1 AS next FROM events WHERE conversation_id = ?", conversationId)?.next);
      const parent = this.head(conversationId);
      const at = now();
      this.#db.run("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)", id, conversationId, seq, parent, kind, at, JSON.stringify(body));
      if (prefix) this.#db.run("INSERT INTO prefixes VALUES (?, ?)", id, JSON.stringify(prefix));
      this.#db.run("UPDATE conversations SET head = ?, version = version + 1, updated_at = ? WHERE id = ?", id, at, conversationId);
      if (kind === "user" || kind === "assistant") this.#index(conversationId, id, (body as { text: string }).text);
      return { id, conversationId, seq, parentId: parent, kind, at, body } as unknown as EventOf<K>;
    });
  }
  /** Adds an event of another conversation as it was, with the ids and the place it has here. The head stays. */
  putCopy({ id, conversationId, seq, parentId, kind, at, body }: ConversationEvent): void {
    this.#db.run("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)", id, conversationId, seq, parentId, kind, at, JSON.stringify(body));
    if (kind === "user" || kind === "assistant") this.#index(conversationId, id, body.text);
  }
  prefix(eventId: string): PrefixBody { return JSON.parse(String(this.#db.get("SELECT body FROM prefixes WHERE event_id = ?", eventId)?.body)) as PrefixBody; }

  /** The branch that ends at `from`, oldest first. The events are shared, so nobody can change them. */
  path(conversationId: string, from: string | null = this.head(conversationId)): ConversationEvent[] {
    if (from === null) return [];
    const branch = this.#continued(conversationId, from) ?? this.#loaded(conversationId, from);
    this.#branches.delete(conversationId);
    if (branch.length) this.#branches.set(conversationId, branch);
    for (const [oldest] of this.#branches) if (this.#branches.size > branchesKept) this.#branches.delete(oldest);
    return [...branch];
  }
  /** From the remembered branch and the few events since, or nothing if they do not meet. */
  #continued(conversationId: string, from: string): readonly ConversationEvent[] | undefined {
    const known = this.#branches.get(conversationId);
    if (!known) return undefined;
    const since: ConversationEvent[] = [];
    for (let id: string | null = from; id !== null && since.length <= fetchedSingly;) {
      const place = known.findLastIndex((event) => event.id === id);
      if (place >= 0) return place === known.length - 1 && !since.length ? known : [...known.slice(0, place + 1), ...since.reverse()];
      const row = this.#db.get("SELECT * FROM events WHERE id = ? AND conversation_id = ?", id, conversationId);
      if (!row) return undefined;
      const event = frozen(this.#event(row));
      since.push(event);
      id = event.parentId;
    }
    return undefined;
  }
  #loaded(conversationId: string, from: string): ConversationEvent[] {
    return this.#db.all(
      `WITH RECURSIVE branch(id, parent_id, depth) AS (
         SELECT id, parent_id, 0 FROM events WHERE id = ? AND conversation_id = ?
         UNION ALL SELECT e.id, e.parent_id, depth + 1 FROM events e JOIN branch b ON e.id = b.parent_id
       ) SELECT e.* FROM branch b JOIN events e ON e.id = b.id ORDER BY depth DESC`, from, conversationId).map((row) => frozen(this.#event(row)));
  }
  /** The newest end of the branch that starts at `eventId`. */
  tipBelow(conversationId: string, eventId: string): string {
    let current = this.event(conversationId, eventId).id;
    // In order of age, so the newest child of each is the one that stays.
    const newest = new Map(this.#db.all("SELECT id, parent_id FROM events WHERE conversation_id = ? AND parent_id IS NOT NULL ORDER BY seq", conversationId).map((row) => [String(row.parent_id), String(row.id)]));
    for (let next = newest.get(current); next !== undefined; next = newest.get(current)) current = next;
    return current;
  }

  #index(conversationId: string, eventId: string | null, text: string): void {
    if (eventId === null) this.#db.run("DELETE FROM search_texts WHERE conversation_id = ? AND event_id IS NULL", conversationId);
    if (!text) return;
    const folded = fold(text);
    this.#db.run("INSERT INTO search_texts (conversation_id, event_id, at, text, folded, words) VALUES (?, ?, ?, ?, ?, array_to_tsvector(string_to_array(?, ' ')))",
      conversationId, eventId, now(), text, folded, wordSet(wordsOf(folded)));
  }
  /** Newest first. Finds texts with every word, the last one perhaps unfinished; failing that, texts with exactly these characters. */
  search(query: string): SearchHit[] {
    const wanted = fold(query.trim());
    const words = wordsOf(wanted);
    const plain = words.length > 0 && !/[^\p{L}\p{N}\s]/u.test(wanted);
    const find = (condition: string, value: string) => this.#db.all(
      `SELECT t.conversation_id, t.event_id, t.at, t.text, t.folded, c.title FROM search_texts t JOIN conversations c ON c.id = t.conversation_id WHERE ${condition} ORDER BY t.at DESC, t.id DESC LIMIT 50`, value);
    let rows = plain ? find("t.words @@ ?::tsquery", words.map((word, i) => queryWord(word, i === words.length - 1)).join(" & ")) : [];
    if (!rows.length && wanted.length >= 3) rows = find("strpos(t.folded, ?) > 0", wanted);
    return rows.map((row) => {
      const found = unfoldedPlace(String(row.text), Math.max(0, String(row.folded).indexOf(plain ? (words[0] as string) : wanted)));
      return { conversationId: String(row.conversation_id), title: String(row.title), eventId: row.event_id === null ? null : String(row.event_id), excerpt: excerpt(String(row.text), found), at: String(row.at) };
    });
  }

  saveAttachment(conversationId: string, attachment: Attachment): void {
    this.#db.run("INSERT INTO attachments VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body", attachment.id, conversationId, JSON.stringify(attachment));
  }
  attachments(conversationId: string): Attachment[] { return this.#db.all("SELECT body FROM attachments WHERE conversation_id = ?", conversationId).map((row) => JSON.parse(String(row.body)) as Attachment); }
  deleteAttachment(id: string): void { this.#db.run("DELETE FROM attachments WHERE id = ?", id); }
  attachment(conversationId: string, id: string): Attachment {
    const row = this.#db.get("SELECT body FROM attachments WHERE id = ? AND conversation_id = ?", id, conversationId);
    if (!row) throw notFound("attachment");
    return JSON.parse(String(row.body)) as Attachment;
  }
}
