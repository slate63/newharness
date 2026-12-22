import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";

/** "Always allow" rules: per person and workspace, made only by the person's own click with their password. */
export class ApprovalRules {
  readonly #db: Database;
  constructor(db: Database) { this.#db = db; }
  for(workspaceId: string | null): string[] { return this.#db.all("SELECT rule FROM approval_rules WHERE coalesce(workspace_id, '') = ?", workspaceId ?? "").map((row) => String(row.rule)); }
  list(): { id: string; workspaceId: string | null; rule: string; createdAt: string }[] {
    return this.#db.all("SELECT * FROM approval_rules ORDER BY rule").map((row) => ({ id: String(row.id), workspaceId: row.workspace_id === null ? null : String(row.workspace_id), rule: String(row.rule), createdAt: String(row.updated_at) }));
  }
  add(workspaceId: string | null, rule: string): void { this.#db.run("INSERT INTO approval_rules VALUES (?, 1, ?, ?, ?, ?) ON CONFLICT DO NOTHING", newId(), sha256(rule), now(), workspaceId, rule); }
  remove(id: string): boolean { return this.#db.run("DELETE FROM approval_rules WHERE id = ?", id) > 0; }
}
