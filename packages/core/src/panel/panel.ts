import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyChanges, type TextChange } from "@newharness/documents";
import type { PanelItem, PanelType } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { fileName } from "../items/export/file-name.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

export const largestItem = 2_000_000;
const extensions: Record<string, string> = { markdown: "md", html: "html", svg: "svg", diagram: "mmd", sheet: "csv", slides: "md" };

/** The person goes on with their own version for this long before another one begins. */
const sameVersion = 10 * 60_000;
/** Beside the first version, how many of the newest are kept. */
const newestKept = 199;
/** Where the text of an item came from. Once set, a mark is never taken away. */
export type Marks = { outside?: boolean; copied?: boolean; webText?: boolean };
type NewItem = { type: PanelType; title: string; content: string; language: string };
type Maker = "model" | "user";
type Change = { content: string } | { changes: TextChange[] };

const oneLineEnd = (text: string): string => text.replace(/\r\n?/g, "\n");
function sized(content: string): string {
  if (content.length > largestItem) throw new UserError("invalid", "That is too large for the side panel: at most 2 MB.");
  return oneLineEnd(content);
}
function changed(text: string, changes: TextChange[]): string {
  try { return applyChanges(text, changes.map(([from, to, insert]) => [from, to, oneLineEnd(insert)])); } catch (error) {
    throw error instanceof RangeError ? new UserError("invalid", "That change does not fit the text.") : error;
  }
}

/** Things made in a conversation that are shown beside it. A change adds a version, except that the person goes on with one they just began and the model does not know. */
export class Panel {
  /** Whether a conversation holds text the person did not write, and text from the web. Set by the feature; until then what a model writes counts as both. */
  holdsOutside: (space: UserSpace, conversationId: string) => boolean = () => true;
  holdsWeb: (space: UserSpace, conversationId: string) => boolean = () => true;
  /** Marks a conversation as holding text from the web, before its model is shown the text of an item that does. Set by the feature. */
  markWeb: (space: UserSpace, conversationId: string) => void = () => {};
  /** Reserves room for a new version, or refuses. Who writes asks first, because the writing itself does not wait. `freshMs`: how old the count may be. */
  ensureRoom: (userId: string, bytes: number, freshMs?: number) => Promise<() => void> = async () => () => {};
  /** Told after every change, also after a removal, when the item is no longer found. */
  readonly onChange: ((space: UserSpace, conversationId: string, id: string) => void)[] = [];
  /** Told of each item that now belongs to another conversation, while the one it came from is still there. */
  readonly onMoved: ((space: UserSpace, id: string, from: string, to: string) => void)[] = [];

  #db(space: UserSpace, conversationId: string): Database { return space.storeFor(conversationId).db; }
  #folder(space: UserSpace, conversationId: string, id: string): string { return join(space.conversationFolder(conversationId), "panel", id); }
  #file(space: UserSpace, conversationId: string, id: string, version: number): string { return join(this.#folder(space, conversationId, id), String(version)); }
  #row(space: UserSpace, conversationId: string, id: string): Row {
    const row = this.#db(space, conversationId).get("SELECT * FROM panel_items WHERE id = ? AND conversation_id = ?", id, conversationId);
    if (!row) throw notFound("side-panel item");
    return row;
  }
  #item(space: UserSpace, row: Row, its?: readonly Row[]): PanelItem {
    const [id, conversationId] = [String(row.id), String(row.conversation_id)];
    const versions = (its ?? this.#db(space, conversationId).all("SELECT * FROM panel_versions WHERE item_id = ? ORDER BY number", id))
      .map((version) => ({ number: Number(version.number), at: String(version.at), by: version.made_by as Maker, hash: String(version.hash) }));
    return {
      id, conversationId, type: row.type as PanelType, title: String(row.title), language: String(row.language), updatedAt: String(row.updated_at), versions,
      outside: row.outside === 1, dataOpen: row.data_open === 1, bytes: statSync(this.#file(space, conversationId, id, versions.at(-1)?.number ?? 0), { throwIfNoEntry: false })?.size ?? 0,
    };
  }
  list(space: UserSpace, conversationId: string): PanelItem[] {
    return this.#db(space, conversationId).all("SELECT * FROM panel_items WHERE conversation_id = ? ORDER BY updated_at DESC", conversationId).map((row) => this.#item(space, row));
  }
  get(space: UserSpace, conversationId: string, id: string): PanelItem { return this.#item(space, this.#row(space, conversationId, id)); }
  /** Items of any conversations that are not incognito, by their ids. All are read at once, because one after the other takes long. */
  several(space: UserSpace, ids: readonly string[]): Map<string, PanelItem> {
    const read = (sql: string): Row[] => space.db.all(sql, JSON.stringify(ids));
    const versions = Map.groupBy(read("SELECT * FROM panel_versions WHERE item_id IN (SELECT json_array_elements_text(?::json)) ORDER BY number"), (row) => String(row.item_id));
    return new Map(read("SELECT * FROM panel_items WHERE id IN (SELECT json_array_elements_text(?::json))").map((row) => [String(row.id), this.#item(space, row, versions.get(String(row.id)) ?? [])]));
  }
  /** Whether a model wrote it while text from the web was there. */
  hasWebText(space: UserSpace, conversationId: string, id: string): boolean { return this.#row(space, conversationId, id).web_text === 1; }
  /** The items that were copied here from another chat. */
  copied(space: UserSpace, conversationId: string): { id: string; title: string }[] {
    return this.#db(space, conversationId).all("SELECT id, title FROM panel_items WHERE conversation_id = ? AND copied = 1", conversationId).map((row) => ({ id: String(row.id), title: String(row.title) }));
  }

  /** What a model writes gets the marks of its conversation. `marks` are those the text brings along itself. */
  create(space: UserSpace, conversationId: string, input: NewItem, by: Maker = "model", marks: Marks = {}): PanelItem {
    return this.#create(space, conversationId, input, by, this.#marksOf(space, conversationId, by, marks));
  }
  #marksOf(space: UserSpace, conversationId: string, by: Maker, { outside = false, copied = false, webText = false }: Marks = {}): Required<Marks> {
    const byModel = by === "model";
    return { outside: outside || (byModel && this.holdsOutside(space, conversationId)), copied, webText: webText || (byModel && this.holdsWeb(space, conversationId)) };
  }
  #create(space: UserSpace, conversationId: string, input: NewItem, by: Maker, marks: Required<Marks>): PanelItem {
    const db = this.#db(space, conversationId);
    const id = newId();
    const text = sized(input.content);
    this.#write(space, conversationId, id, 1, text, () => {
      db.run("INSERT INTO panel_items (id, conversation_id, type, title, language, updated_at, outside, copied, web_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, conversationId, input.type, input.title, input.language, now(), Number(marks.outside), Number(marks.copied), Number(marks.webText));
      this.#insertVersion(db, id, 1, text, by);
    });
    return this.#told(space, conversationId, id);
  }
  update(space: UserSpace, conversationId: string, id: string, content: string, title?: string): PanelItem {
    return this.#add(space, conversationId, id, content, "model", title);
  }
  restore(space: UserSpace, conversationId: string, id: string, version: number): PanelItem {
    return this.#add(space, conversationId, id, this.content(space, conversationId, id, version).content, "user");
  }
  /** The person's own change of the text with this hash. It is refused when that is no longer the newest. */
  save(space: UserSpace, conversationId: string, id: string, baseHash: string, change: Change): PanelItem {
    const { newest, text, same } = this.#edited(space, conversationId, id, baseHash, change);
    if (same) return this.get(space, conversationId, id);
    const db = this.#db(space, conversationId);
    if (newest.made_by !== "user" || newest.seen === 1 || Date.now() - Date.parse(String(newest.at)) >= sameVersion) return this.#add(space, conversationId, id, text, "user");
    this.#write(space, conversationId, id, Number(newest.number), text, () => {
      db.run("UPDATE panel_versions SET hash = ? WHERE item_id = ? AND number = ?", sha256(text), id, newest.number as number);
      db.run("UPDATE panel_items SET updated_at = ? WHERE id = ?", now(), id);
    });
    return this.#told(space, conversationId, id);
  }
  /** What `save` would write, or null when the text stays as it is. It refuses what `save` refuses. */
  bytesToSave(space: UserSpace, conversationId: string, id: string, baseHash: string, change: Change): number | null {
    const { text, same } = this.#edited(space, conversationId, id, baseHash, change);
    return same ? null : Buffer.byteLength(text);
  }
  #edited(space: UserSpace, conversationId: string, id: string, baseHash: string, change: Change): { newest: Row; text: string; same: boolean } {
    const before = this.content(space, conversationId, id).content;
    const newest = this.#db(space, conversationId).get("SELECT * FROM panel_versions WHERE item_id = ? ORDER BY number DESC LIMIT 1", id);
    if (newest?.hash !== baseHash) throw new UserError("conflict", "This was changed meanwhile. Load the newest version and try again.");
    const text = sized("content" in change ? change.content : changed(before, change.changes));
    return { newest, text, same: text === before };
  }
  change(space: UserSpace, conversationId: string, id: string, { title, language, dataOpen }: { title?: string | undefined; language?: string | undefined; dataOpen?: boolean | undefined }): PanelItem {
    const item = this.get(space, conversationId, id);
    this.#db(space, conversationId).run("UPDATE panel_items SET title = ?, language = ?, data_open = ?, updated_at = ? WHERE id = ?", title ?? item.title, language ?? item.language, Number(dataOpen ?? item.dataOpen), now(), id);
    return this.#told(space, conversationId, id);
  }
  /** With all versions and with what was entered in it. */
  remove(space: UserSpace, conversationId: string, id: string): void {
    this.#row(space, conversationId, id);
    this.#db(space, conversationId).run("DELETE FROM panel_items WHERE id = ?", id);
    rmSync(this.#folder(space, conversationId, id), { recursive: true, force: true });
    this.#tell(space, conversationId, id);
  }
  /** The newest version alone, with the marks of its text and without what was entered in it. The other conversation is not marked before its model is shown the text. */
  copy(space: UserSpace, from: { conversationId: string; id: string }, to: string): PanelItem {
    const row = this.#row(space, from.conversationId, from.id);
    const { type, title, language, outside, versions } = this.#item(space, row);
    const { content } = this.content(space, from.conversationId, from.id);
    return this.#create(space, to, { type, title, language, content }, versions.at(-1)?.by ?? "model", { outside, copied: true, webText: row.web_text === 1 });
  }
  /** All items of a conversation, as they are, to another one in the same tables. If one cannot be moved, none is. */
  moveAll(space: UserSpace, from: string, to: string): number {
    const ids = this.list(space, from).map(({ id }) => id);
    const moved: string[] = [];
    try {
      mkdirSync(join(space.conversationFolder(to), "panel"), { recursive: true, mode: 0o700 });
      for (const id of ids) {
        // It is there already when the server stopped halfway the last time.
        if (!existsSync(this.#folder(space, from, id))) continue;
        renameSync(this.#folder(space, from, id), this.#folder(space, to, id));
        moved.push(id);
      }
      this.#db(space, from).run("UPDATE panel_items SET conversation_id = ? WHERE conversation_id = ?", to, from);
    } catch (error) {
      for (const id of moved) renameSync(this.#folder(space, to, id), this.#folder(space, from, id));
      throw error;
    }
    for (const id of ids) for (const tell of this.onMoved) tell(space, id, from, to);
    return ids.length;
  }
  /** The model was told of this version, so the person's next change makes another. */
  markSeen(space: UserSpace, conversationId: string, id: string, version: number): void {
    this.#row(space, conversationId, id);
    this.#db(space, conversationId).run("UPDATE panel_versions SET seen = 1 WHERE item_id = ? AND number = ?", id, version);
  }

  #add(space: UserSpace, conversationId: string, id: string, content: string, by: Maker, title?: string): PanelItem {
    const row = this.#row(space, conversationId, id);
    const db = this.#db(space, conversationId);
    const text = sized(content);
    const marks = this.#marksOf(space, conversationId, by);
    const number = Number(db.get("SELECT coalesce(max(number), 0) + 1 AS next FROM panel_versions WHERE item_id = ?", id)?.next);
    let old: Row[] = [];
    this.#write(space, conversationId, id, number, text, () => {
      this.#insertVersion(db, id, number, text, by);
      db.run("UPDATE panel_items SET title = ?, updated_at = ?, outside = greatest(outside, ?), web_text = greatest(web_text, ?) WHERE id = ?", title || String(row.title), now(), Number(marks.outside), Number(marks.webText), id);
      old = db.all(`DELETE FROM panel_versions WHERE item_id = ? AND number > (SELECT min(number) FROM panel_versions WHERE item_id = ?)
        AND number IN (SELECT number FROM panel_versions WHERE item_id = ? ORDER BY number DESC OFFSET ${newestKept}) RETURNING number`, id, id, id);
    });
    for (const version of old) rmSync(this.#file(space, conversationId, id, Number(version.number)), { force: true });
    return this.#told(space, conversationId, id);
  }
  #insertVersion(db: Database, id: string, number: number, text: string, by: Maker): void {
    db.run("INSERT INTO panel_versions (item_id, number, at, made_by, hash, seen) VALUES (?, ?, ?, ?, ?, ?)", id, number, now(), by, sha256(text), by === "model" ? 1 : 0);
  }
  /** The file takes its place only after its rows were written, and in one step, so a failure leaves the text that was there. */
  #write(space: UserSpace, conversationId: string, id: string, version: number, text: string, rows: () => void): void {
    const file = this.#file(space, conversationId, id, version);
    const fresh = `${file}.new`;
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(fresh, text);
      this.#db(space, conversationId).transaction(() => { rows(); renameSync(fresh, file); });
    } catch (error) { rmSync(fresh, { force: true }); throw error; }
  }
  #tell(space: UserSpace, conversationId: string, id: string): void { for (const tell of this.onChange) tell(space, conversationId, id); }
  #told(space: UserSpace, conversationId: string, id: string): PanelItem { this.#tell(space, conversationId, id); return this.get(space, conversationId, id); }

  /** Exactly what is on the disk. Items from before line ends were made the same can hold others. */
  stored(space: UserSpace, conversationId: string, id: string, version?: number): { version: number; content: string; hash: string } {
    const { versions } = this.get(space, conversationId, id);
    const wanted = version === undefined ? versions.at(-1) : versions.find((entry) => entry.number === version);
    if (!wanted) throw notFound("version");
    return { version: wanted.number, content: readFileSync(this.#file(space, conversationId, id, wanted.number), "utf8"), hash: wanted.hash };
  }
  /** The text with line ends as `\n`, which is what places in it count by. The hash is that of what is stored. */
  content(space: UserSpace, conversationId: string, id: string, version?: number): { version: number; content: string; hash: string } {
    const found = this.stored(space, conversationId, id, version);
    return { ...found, content: oneLineEnd(found.content) };
  }
}

export function downloadName(item: PanelItem): string {
  const known: Record<string, string> = { python: "py", javascript: "js", typescript: "ts", bash: "sh", shell: "sh", rust: "rs", go: "go", java: "java", c: "c", "c++": "cpp", ruby: "rb", sql: "sql", json: "json", yaml: "yaml", css: "css", html: "html", csv: "csv", text: "txt" };
  const extension = extensions[item.type] ?? known[item.language.toLowerCase()] ?? (/^[a-z0-9]{1,8}$/i.test(item.language) ? item.language.toLowerCase() : "txt");
  return fileName(item.title, extension);
}
