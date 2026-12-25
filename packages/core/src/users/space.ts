import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { UserSettings } from "@newharness/protocol";
import { ConversationStore, type StoredConversation, unwritten } from "../conversation/store.ts";
import { notFound } from "../errors.ts";
import { MadeFiles } from "../files/made.ts";
import { Pictures } from "../pictures/pictures.ts";
import type { Database, Store } from "../storage/database.ts";
import { newId } from "../storage/ids.ts";
import { readUserSettings, writeUserSettings } from "../storage/settings.ts";

/** Ends the name of a folder whose conversation is still being made. No id holds a point. */
export const unfinished = ".unfinished";

/** Told when a conversation is gone, whichever way it went. */
export type DeletedListener = (space: UserSpace, conversationId: string) => void;

/** Everything on the server that belongs to one person: one set of tables and one folder. */
export class UserSpace {
  readonly id: string;
  readonly folder: string;
  readonly db: Database;
  readonly conversations: ConversationStore;
  /** Incognito conversations live only in memory and a folder that is wiped. */
  readonly #incognito = new Map<string, { store: ConversationStore; key: string }>();
  readonly #incognitoFolder: string;
  /** Conversations that are only asked about. They have no messages, and no list names them. */
  readonly #tried = new Map<string, StoredConversation>();
  readonly #tables: Store;
  readonly #onDeleted: readonly DeletedListener[];

  constructor(id: string, dataDir: string, tables: Store, onDeleted: readonly DeletedListener[] = []) {
    this.id = id;
    this.#onDeleted = onDeleted;
    this.folder = join(dataDir, "users", id);
    this.#incognitoFolder = join(dataDir, "incognito", id);
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    this.#tables = tables;
    this.db = tables.user(id);
    this.conversations = new ConversationStore(this.db);
  }

  storeFor(conversationId: string): ConversationStore {
    const store = this.#incognito.get(conversationId)?.store ?? this.conversations;
    if (!this.#tried.has(conversationId) && !store.has(conversationId)) throw notFound("conversation");
    return store;
  }
  has(conversationId: string): boolean { return this.#incognito.has(conversationId) || this.conversations.has(conversationId); }
  conversation(id: string): StoredConversation { return this.#tried.get(id) ?? this.storeFor(id).get(id); }
  /** With `fill`, what it begins with is written together with it, so nobody ever sees it without. */
  createConversation(input: Parameters<ConversationStore["create"]>[0], id = newId(), fill?: (store: ConversationStore) => void): StoredConversation {
    const make = (store: ConversationStore): StoredConversation => store.db.transaction(() => { const made = store.create(input, id); fill?.(store); return fill ? store.get(id) : made; });
    if (!input.incognito) return make(this.conversations);
    const key = newId();
    const store = new ConversationStore(this.#tables.incognito(key));
    try {
      const conversation = make(store);
      this.#incognito.set(id, { store, key });
      return conversation;
    } catch (error) { this.#tables.endIncognito(key); throw error; }
  }
  /** Lets `work` ask about a conversation as if it had just been made. It is written nowhere, and gone when `work` ends. */
  async tryConversation<T>(input: Parameters<ConversationStore["create"]>[0], work: (conversation: StoredConversation) => Promise<T>): Promise<T> {
    const conversation = unwritten(input);
    this.#tried.set(conversation.id, conversation);
    try { return await work(conversation); } finally { this.#tried.delete(conversation.id); }
  }
  incognitoConversations(): StoredConversation[] { return [...this.#incognito].map(([id, { store }]) => store.get(id)); }
  deleteConversation(id: string): void {
    const incognito = this.#incognito.get(id);
    if (incognito) { this.#tables.endIncognito(incognito.key); this.#incognito.delete(id); }
    else this.conversations.delete(id);
    rmSync(this.conversationFolder(id, incognito !== undefined), { recursive: true, force: true });
    for (const tell of this.#onDeleted) tell(this, id);
  }
  conversationFolder(id: string, incognito = this.#incognito.has(id)): string { return join(incognito ? this.#incognitoFolder : join(this.folder, "conversations"), id); }

  /** Where the files of a conversation gather that does not exist yet. */
  unfinishedFolder(id: string, incognito: boolean): string { return `${this.conversationFolder(id, incognito)}${unfinished}`; }
  /** At a start: copies that a stop of the server cut short. */
  clearUnfinished(): void {
    const folder = join(this.folder, "conversations");
    if (existsSync(folder)) for (const name of readdirSync(folder)) if (name.endsWith(unfinished)) rmSync(join(folder, name), { recursive: true, force: true });
  }

  settings(): UserSettings { return readUserSettings(this.db); }
  updateSettings(change: Partial<UserSettings>): UserSettings { return writeUserSettings(this.db, change); }

  close(): void {
    for (const { key } of this.#incognito.values()) this.#tables.endIncognito(key);
    this.#incognito.clear();
    rmSync(this.#incognitoFolder, { recursive: true, force: true });
  }
}

export class UserSpaces {
  /** The files that conversations made. The files feature gives it what it needs. */
  readonly made = new MadeFiles();
  readonly pictures = new Pictures(this.made);
  /** Called after a conversation of anybody is gone. Each listener catches its own errors, so that nothing it does can make a deletion fail. */
  readonly onDeleted: DeletedListener[] = [];
  readonly #removed = new Set<string>();
  readonly #spaces = new Map<string, UserSpace>();
  readonly #dataDir: string;
  readonly #tables: Store;
  constructor(dataDir: string, tables: Store) {
    this.#dataDir = dataDir;
    this.#tables = tables;
    mkdirSync(join(dataDir, "users"), { recursive: true, mode: 0o700 });
    // Left over only if the server stopped without closing them.
    rmSync(join(dataDir, "incognito"), { recursive: true, force: true });
  }
  get(userId: string): UserSpace {
    // Something may still finish for a person who has just been removed. It must not make a new, empty place for them.
    if (this.#removed.has(userId)) throw notFound("account");
    let space = this.#spaces.get(userId);
    if (!space) this.#spaces.set(userId, (space = new UserSpace(userId, this.#dataDir, this.#tables, this.onDeleted)));
    return space;
  }
  stored(): string[] { return readdirSync(join(this.#dataDir, "users")); }
  /** Closes and removes everything the person had. */
  remove(userId: string): void {
    this.#removed.add(userId);
    try {
      this.#spaces.get(userId)?.close();
      this.#spaces.delete(userId);
      this.#tables.removeUser(userId);
      rmSync(join(this.#dataDir, "users", userId), { recursive: true, force: true });
    } catch (error) { this.keep(userId); throw error; }
  }
  /** The person stays after all, because a later step of the removal failed. It can be tried again. */
  keep(userId: string): void { this.#removed.delete(userId); }
  close(): void { for (const space of this.#spaces.values()) space.close(); this.#spaces.clear(); }
}
