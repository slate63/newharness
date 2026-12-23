import { setImmediate as breathe, setTimeout as pause } from "node:timers/promises";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { fold, wordSet, wordsOf } from "../storage/words.ts";
import type { UserSpace } from "../users/space.ts";

/** While a person types, a save comes every second or two. Their words are looked at so long after the last one. */
const quietMs = 10_000;
/** So much of a text is searched, and so much of it is shown in the list. */
const searched = 200_000;
const shown = 200;
/** Those whose text says something to a person. */
const readable = new Set(["markdown", "code", "sheet", "slides"]);
/** Items from before are looked at a few at a time, so that others are served in between. */
const batch = 20;
const batchPauseMs = 200;

/** Writes what the library searches: the title and the newest text of each item. Nothing of an incognito conversation is ever written, not even into its own tables. */
export class ItemTexts {
  readonly #services: Pick<Services, "panel" | "spaces" | "accounts" | "config">;
  readonly #waiting = new Map<string, NodeJS.Timeout>();
  readonly #closed = new AbortController();
  #catchingUp = false;
  constructor(services: Pick<Services, "panel" | "spaces" | "accounts" | "config">) { this.#services = services; }

  /** After every change of an item, and after its removal. */
  changed(space: UserSpace, conversationId: string, id: string): void {
    this.#attempt(() => {
      if (!space.conversations.has(conversationId)) return;
      const key = `${space.id} ${id}`;
      this.#forget(key);
      const newest = space.db.get("SELECT v.made_by, t.item_id AS known FROM panel_versions v LEFT JOIN panel_texts t ON t.item_id = v.item_id WHERE v.item_id = ? ORDER BY v.number DESC LIMIT 1", id);
      if (!newest) return;
      if (newest.made_by === "model" || newest.known === null) return this.#write(space, id);
      this.#waiting.set(key, setTimeout(() => { this.#waiting.delete(key); this.#attempt(() => this.#write(space, id)); }, quietMs).unref());
    });
  }

  /** Items from before there was an index, and those whose last change it missed, because the server stopped or the item was copied with its chat too soon. */
  async catchUp(): Promise<void> {
    if (this.#catchingUp) return;
    this.#catchingUp = true;
    try { for (const { id } of this.#services.accounts.users()) await this.#catchUpFor(id); } finally { this.#catchingUp = false; }
  }
  async #catchUpFor(userId: string): Promise<void> {
    const { signal } = this.#closed;
    /** Asked again after every wait, because the person can be removed meanwhile. */
    const own = (): UserSpace | undefined => (signal.aborted || !this.#services.accounts.user(userId) ? undefined : this.#services.spaces.get(userId));
    for (let after = ""; ;) {
      const ids = own()?.db.all(`SELECT i.id FROM panel_items i LEFT JOIN panel_texts t ON t.item_id = i.id WHERE i.id COLLATE "C" > ? AND (t.item_id IS NULL OR t.at <> i.updated_at) ORDER BY i.id COLLATE "C" LIMIT ${batch}`, after).map((row) => String(row.id)) ?? [];
      for (const id of ids) {
        const space = own();
        if (!space) return;
        // One that is being typed in has its turn when that pauses.
        if (!this.#waiting.has(`${userId} ${id}`)) this.#attempt(() => this.#write(space, id));
        await breathe();
      }
      if (ids.length < batch) return;
      after = ids.at(-1) as string;
      await pause(batchPauseMs, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }

  /** The item is looked up by its id alone: it may have moved to another conversation since. */
  #write(space: UserSpace, id: string): void {
    const item = space.db.get("SELECT conversation_id, type, title, updated_at FROM panel_items WHERE id = ?", id);
    if (!item) return;
    const text = this.#textOf(space, item, id);
    const start = readable.has(String(item.type)) ? [...text.slice(0, 2 * shown)].slice(0, shown).join("") : "";
    const folded = fold(`${String(item.title)}\n${text}`);
    space.db.run(
      `INSERT INTO panel_texts (item_id, start, folded, words, at) VALUES (?, ?, ?, array_to_tsvector(string_to_array(?, ' ')), ?)
       ON CONFLICT (item_id) DO UPDATE SET start = excluded.start, folded = excluded.folded, words = excluded.words, at = excluded.at`,
      id, start, folded, wordSet(wordsOf(folded)), item.updated_at as string);
  }
  #textOf(space: UserSpace, item: Row, id: string): string {
    try { return this.#services.panel.content(space, String(item.conversation_id), id).content.slice(0, searched); } catch (error) {
      // Its file is lost. It can still be found by its title.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  /** An item that cannot be indexed is still an item: whoever changed it is not told. */
  #attempt(work: () => void): void {
    try { work(); } catch (error) { this.#services.config.log(`The index of the library: ${error instanceof Error ? error.message : String(error)}`); }
  }
  #forget(key: string): void { clearTimeout(this.#waiting.get(key)); this.#waiting.delete(key); }
  remove(userId: string): void { for (const key of [...this.#waiting.keys()]) if (key.startsWith(`${userId} `)) this.#forget(key); }
  /** What still waits is found by the next `catchUp`. */
  close(): void { this.#closed.abort(); for (const key of [...this.#waiting.keys()]) this.#forget(key); }
}
