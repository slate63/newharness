import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PanelItem, PanelType } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

export const largestItem = 2_000_000;
const extensions: Record<string, string> = { markdown: "md", html: "html", svg: "svg", diagram: "mmd" };

/** Things the model made that are shown beside a conversation. Every change adds a version; none is overwritten. */
export class Panel {
  #db(space: UserSpace, conversationId: string): Database { return space.storeFor(conversationId).db; }
  #file(space: UserSpace, conversationId: string, id: string, version: number): string { return join(space.conversationFolder(conversationId), "panel", id, String(version)); }
  #item(db: Database, row: Row): PanelItem {
    return {
      id: String(row.id), conversationId: String(row.conversation_id), type: row.type as PanelType, title: String(row.title), language: String(row.language), updatedAt: String(row.updated_at),
      versions: db.all("SELECT * FROM panel_versions WHERE item_id = ? ORDER BY number", String(row.id)).map((version) => ({ number: Number(version.number), at: String(version.at), by: version.made_by as "model" | "user" })),
    };
  }
  list(space: UserSpace, conversationId: string): PanelItem[] {
    const db = this.#db(space, conversationId);
    return db.all("SELECT * FROM panel_items WHERE conversation_id = ? ORDER BY updated_at DESC", conversationId).map((row) => this.#item(db, row));
  }
  get(space: UserSpace, conversationId: string, id: string): PanelItem {
    const db = this.#db(space, conversationId);
    const row = db.get("SELECT * FROM panel_items WHERE id = ? AND conversation_id = ?", id, conversationId);
    if (!row) throw notFound("side-panel item");
    return this.#item(db, row);
  }

  create(space: UserSpace, conversationId: string, input: { type: PanelType; title: string; content: string; language: string }): PanelItem {
    const id = newId();
    this.#db(space, conversationId).run("INSERT INTO panel_items VALUES (?, ?, ?, ?, ?, ?)", id, conversationId, input.type, input.title, input.language, now());
    return this.#add(space, conversationId, id, input.content, "model");
  }
  update(space: UserSpace, conversationId: string, id: string, content: string, title?: string): PanelItem {
    this.get(space, conversationId, id);
    if (title) this.#db(space, conversationId).run("UPDATE panel_items SET title = ? WHERE id = ?", title, id);
    return this.#add(space, conversationId, id, content, "model");
  }
  restore(space: UserSpace, conversationId: string, id: string, version: number): PanelItem {
    return this.#add(space, conversationId, id, this.content(space, conversationId, id, version).content, "user");
  }
  #add(space: UserSpace, conversationId: string, id: string, content: string, by: "model" | "user"): PanelItem {
    if (content.length > largestItem) throw new UserError("invalid", "That is too large for the side panel: at most 2 MB.");
    const db = this.#db(space, conversationId);
    const number = Number(db.get("SELECT coalesce(max(number), 0) + 1 AS next FROM panel_versions WHERE item_id = ?", id)?.next);
    const file = this.#file(space, conversationId, id, number);
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(file, content);
    db.run("INSERT INTO panel_versions VALUES (?, ?, ?, ?, ?)", id, number, now(), by, sha256(content));
    db.run("UPDATE panel_items SET updated_at = ? WHERE id = ?", now(), id);
    return this.get(space, conversationId, id);
  }
  content(space: UserSpace, conversationId: string, id: string, version?: number): { version: number; content: string } {
    const item = this.get(space, conversationId, id);
    const wanted = version ?? item.versions.at(-1)?.number;
    if (!item.versions.some((entry) => entry.number === wanted)) throw notFound("version");
    return { version: wanted as number, content: readFileSync(this.#file(space, conversationId, id, wanted as number), "utf8") };
  }
}

export function downloadName(item: PanelItem): string {
  const name = item.title.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 80) || "item";
  const known: Record<string, string> = { python: "py", javascript: "js", typescript: "ts", bash: "sh", shell: "sh", rust: "rs", go: "go", java: "java", c: "c", "c++": "cpp", ruby: "rb", sql: "sql", json: "json", yaml: "yaml", css: "css", html: "html", csv: "csv", text: "txt" };
  const extension = extensions[item.type] ?? known[item.language.toLowerCase()] ?? (/^[a-z0-9]{1,8}$/i.test(item.language) ? item.language.toLowerCase() : "txt");
  return new RegExp(`\\.${extension}$`, "i").test(name) ? name : `${name}.${extension}`;
}
