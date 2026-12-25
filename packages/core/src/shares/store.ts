import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Share, SharedCopy, type SharedWithMe } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpaces } from "../users/space.ts";

/** What one person may share at a time, and what one copy may hold. A copy has to fit into one message to the browser. */
export const mostShares = 100;
export const largestCopy = 3_000_000;
export const mostMessages = 2000;
export const mostItems = 50;

/** The same words whether a share was withdrawn, has ended, lost its source, or was never for the person who asks. */
export const notShared = (): UserError => new UserError("not-found", "This is not shared any more.");

export type StoredShare = Omit<Share, "people"> & { ownerId: string };
type NewShare = Pick<StoredShare, "ownerId" | "kind" | "conversationId" | "itemId" | "title" | "audience" | "follows" | "endsAt"> & { secretHash: string | null };
type ShareChange = { /** That of the new copy. */ title?: string | undefined; audience?: StoredShare["audience"] | undefined; follows?: boolean | undefined; endsAt?: string | null | undefined; /** Of the address that anyone can open. Null takes it away. */ secretHash?: string | null | undefined };

/** Ids are made by the server. This keeps a path inside its folder even if one were not. */
function part(id: string): string {
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(id)) throw notShared();
  return id;
}
const stored = (row: Row): StoredShare => ({
  id: String(row.id), ownerId: String(row.owner_id), kind: row.kind as StoredShare["kind"], conversationId: String(row.conversation_id), itemId: row.item_id === null ? null : String(row.item_id), title: String(row.title),
  audience: row.audience as StoredShare["audience"], follows: row.follows === 1, revision: Number(row.revision), bytes: Number(row.bytes), problem: String(row.problem), createdAt: String(row.created_at), endsAt: row.ends_at === null ? null : String(row.ends_at),
});

/**
 * The copies that people show to others: rows in the server's own tables, and the copy itself in `<data>/shares/<owner>/<share>/copy.json`.
 * Nothing here opens the tables or the folder of a person, so a request of somebody a copy is for never reaches them.
 */
export class ShareStore {
  readonly #db: Database;
  readonly #root: string;
  constructor(db: Database, dataDir: string) { this.#db = db; this.#root = join(dataDir, "shares"); }

  /** Where the copies of one person lie. It counts towards what they store. */
  folder(ownerId: string): string { return join(this.#root, part(ownerId)); }
  #folderOf({ ownerId, id }: Pick<StoredShare, "ownerId" | "id">): string { return join(this.folder(ownerId), part(id)); }
  #some(where: string, ...values: (string | number)[]): StoredShare[] { return this.#db.all(`SELECT * FROM shares WHERE ${where} ORDER BY created_at DESC, id`, ...values).map(stored); }

  get(id: string): StoredShare | undefined { return this.#some("id = ?", id)[0]; }
  /** The share that has this address. */
  behind(secretHash: string): StoredShare | undefined { return this.#some("secret_hash = ?", secretHash)[0]; }
  all(): StoredShare[] { return this.#some("1 = 1"); }
  ownedBy(ownerId: string): StoredShare[] { return this.#some("owner_id = ?", ownerId); }
  count(ownerId: string): number { return Number(this.#db.get("SELECT count(*) AS number FROM shares WHERE owner_id = ?", ownerId)?.number ?? 0); }
  ofConversation(ownerId: string, conversationId: string): StoredShare[] { return this.#some("owner_id = ? AND conversation_id = ?", ownerId, conversationId); }
  ofItem(ownerId: string, itemId: string): StoredShare[] { return this.#some("owner_id = ? AND item_id = ?", ownerId, itemId); }

  /** The chosen people of a share, by name. For one that is for everyone the rows only say who opened it, so nobody is named. */
  people(share: Pick<StoredShare, "id" | "audience">): { id: string; name: string }[] {
    if (share.audience !== "people") return [];
    return this.#db.all("SELECT u.id, u.username FROM share_people p JOIN users u ON u.id = p.user_id WHERE p.share_id = ? ORDER BY u.name_key", share.id).map((row) => ({ id: String(row.id), name: String(row.username) }));
  }
  isFor(share: Pick<StoredShare, "id" | "audience">, userId: string): boolean {
    if (share.audience === "everyone") return true;
    return share.audience === "people" && this.#db.get("SELECT 1 AS one FROM share_people WHERE share_id = ? AND user_id = ?", share.id, userId) !== undefined;
  }
  /** What others share with this person now, the newest first. */
  withMe(userId: string, at = now()): SharedWithMe[] {
    return this.#db.all(
      `SELECT s.id, s.kind, s.title, s.created_at, s.ends_at, u.username, p.seen_at FROM shares s JOIN users u ON u.id = s.owner_id LEFT JOIN share_people p ON p.share_id = s.id AND p.user_id = ?
       WHERE s.owner_id <> ? AND u.disabled = 0 AND (s.ends_at IS NULL OR s.ends_at > ?) AND (s.audience = 'everyone' OR (s.audience = 'people' AND p.user_id IS NOT NULL)) ORDER BY s.created_at DESC, s.id`,
      userId, userId, at,
    ).map((row) => ({ id: String(row.id), kind: row.kind as SharedWithMe["kind"], title: String(row.title), by: String(row.username), at: String(row.created_at), endsAt: row.ends_at === null ? null : String(row.ends_at), isNew: row.seen_at === null }));
  }
  /** Notes that the person opened it. Says whether that was the first time. */
  seen(id: string, userId: string): boolean {
    if (this.#db.get("SELECT 1 AS one FROM share_people WHERE share_id = ? AND user_id = ? AND seen_at IS NOT NULL", id, userId)) return false;
    this.#db.run("INSERT INTO share_people (share_id, user_id, seen_at) VALUES (?, ?, ?) ON CONFLICT (share_id, user_id) DO UPDATE SET seen_at = excluded.seen_at", id, userId, now());
    return true;
  }

  /** The copy is on the disk before its rows are written, and gone again when they cannot be. */
  create(input: NewShare, people: readonly string[], text: string): StoredShare {
    const id = newId();
    const share = { ownerId: input.ownerId, id };
    this.#write(share, text);
    try {
      this.#db.transaction(() => {
        this.#db.run(
          "INSERT INTO shares (id, owner_id, kind, conversation_id, item_id, title, audience, follows, revision, bytes, created_at, ends_at, secret_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
          id, input.ownerId, input.kind, input.conversationId, input.itemId, input.title, input.audience, Number(input.follows), Buffer.byteLength(text), now(), input.endsAt, input.secretHash,
        );
        for (const userId of people) this.#db.run("INSERT INTO share_people (share_id, user_id) VALUES (?, ?)", id, userId);
      });
    } catch (error) { rmSync(this.#folderOf(share), { recursive: true, force: true }); throw error; }
    return this.get(id) as StoredShare;
  }
  /** `people`: exactly these from now on. Who stays keeps the mark of having opened it. `text`: a new copy in place of the one before. */
  change(share: StoredShare, change: ShareChange, people?: readonly string[], text?: string): StoredShare {
    const next = { title: change.title ?? share.title, audience: change.audience ?? share.audience, follows: change.follows ?? share.follows, endsAt: change.endsAt === undefined ? share.endsAt : change.endsAt };
    if (text !== undefined) this.#write(share, text);
    this.#db.transaction(() => {
      this.#db.run("UPDATE shares SET title = ?, audience = ?, follows = ?, ends_at = ? WHERE id = ?", next.title, next.audience, Number(next.follows), next.endsAt, share.id);
      if (change.secretHash !== undefined) this.#db.run("UPDATE shares SET secret_hash = ? WHERE id = ?", change.secretHash, share.id);
      if (text !== undefined) this.#db.run("UPDATE shares SET revision = revision + 1, bytes = ?, problem = '' WHERE id = ?", Buffer.byteLength(text), share.id);
      if (people) {
        const stay = new Set(people);
        for (const row of this.#db.all("SELECT user_id FROM share_people WHERE share_id = ?", share.id)) if (!stay.has(String(row.user_id))) this.#db.run("DELETE FROM share_people WHERE share_id = ? AND user_id = ?", share.id, String(row.user_id));
        for (const userId of people) this.#db.run("INSERT INTO share_people (share_id, user_id) VALUES (?, ?) ON CONFLICT (share_id, user_id) DO NOTHING", share.id, userId);
      }
    });
    return this.get(share.id) as StoredShare;
  }
  /** The copy stays as it is from now on. `problem` says why. */
  stopFollowing(id: string, problem: string): void { this.#db.run("UPDATE shares SET follows = 0, problem = ? WHERE id = ?", problem, id); }
  /** The share of an item goes along when the item moves to another conversation of its owner. */
  moveItem(ownerId: string, itemId: string, from: string, to: string): number {
    return this.#db.run("UPDATE shares SET conversation_id = ? WHERE owner_id = ? AND item_id = ? AND conversation_id = ?", to, ownerId, itemId, from);
  }
  /** At once: the rows first, so that nobody is shown a share whose copy is gone. */
  remove(share: Pick<StoredShare, "ownerId" | "id">): void {
    this.#db.run("DELETE FROM shares WHERE id = ?", share.id);
    rmSync(this.#folderOf(share), { recursive: true, force: true });
  }
  removeOwner(ownerId: string): void {
    this.#db.run("DELETE FROM shares WHERE owner_id = ?", ownerId);
    rmSync(this.folder(ownerId), { recursive: true, force: true });
  }
  /** Folders without a row, left when the server stopped between the two steps of a removal. */
  removeStray(): void {
    const names = (folder: string): string[] => { try { return readdirSync(folder); } catch { return []; } };
    const known = new Set(this.#db.all("SELECT id FROM shares").map((row) => String(row.id)));
    for (const owner of names(this.#root)) {
      for (const id of names(join(this.#root, owner))) if (!known.has(id)) rmSync(join(this.#root, owner, id), { recursive: true, force: true });
      // Only when nothing is left in it.
      try { rmdirSync(join(this.#root, owner)); } catch { /* it holds copies */ }
    }
  }

  /** The copy as it was written. */
  text(share: Pick<StoredShare, "ownerId" | "id">): string {
    try { return readFileSync(join(this.#folderOf(share), "copy.json"), "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw notShared();
      throw error;
    }
  }
  read(share: Pick<StoredShare, "ownerId" | "id">): SharedCopy { return SharedCopy.parse(JSON.parse(this.text(share))); }
  /** In one step, so that a failure leaves the copy that was there. */
  #write(share: Pick<StoredShare, "ownerId" | "id">, text: string): void {
    const folder = this.#folderOf(share);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const fresh = join(folder, "copy.json.new");
    try {
      writeFileSync(fresh, text, { mode: 0o600 });
      renameSync(fresh, join(folder, "copy.json"));
    } catch (error) { rmSync(fresh, { force: true }); throw error; }
  }
}

const known = new WeakMap<UserSpaces, ShareStore>();
/** Makes the store of this server and keeps it by its `spaces`, because several servers can run in one process. It opens nothing yet. */
export function openShares({ spaces, db, config }: Pick<Services, "spaces" | "db" | "config">): ShareStore {
  const store = new ShareStore(db, config.dataDir);
  known.set(spaces, store);
  return store;
}
/** The store of this server, for other parts of the core. */
export function sharesOf({ spaces }: Pick<Services, "spaces">): ShareStore {
  const store = known.get(spaces);
  if (!store) throw new Error("This server was started without shared copies.");
  return store;
}
/** The copies a person shares, each as a file for the export of their data, with a name that is no path. None on a server without shared copies. */
export function copiesOf({ spaces }: Pick<Services, "spaces">, ownerId: string): { name: string; text: string }[] {
  const store = known.get(spaces);
  if (!store) return [];
  const used = new Map<string, number>();
  return store.ownedBy(ownerId).flatMap((share) => {
    const title = share.title.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 100).trim().replace(/^\.+/, "") || "copy";
    const count = (used.get(title.toLowerCase()) ?? 0) + 1;
    used.set(title.toLowerCase(), count);
    // One that was withdrawn meanwhile is left out.
    try { return [{ name: count === 1 ? title : `${title} ${count}`, text: store.text(share) }]; } catch (error) { if (error instanceof UserError) return []; throw error; }
  });
}
