import type { Tool as McpTool } from "@modelcontextprotocol/client";
import type { ConnectorCall } from "@newharness/protocol";
import type { Database } from "../storage/database.ts";
import { newId, sha256 } from "../storage/ids.ts";

const daysKept = 90, callsKept = 5000;

/** The kind of agreement to a tool that is set to "Allow". Its subject is `<id of the MCP server>/<name of the tool>`. */
export const allowedTool = "mcp-tool";

/** JSON with the keys in order, so that the same content always gives the same text. */
function sorted(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sorted).join()}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "null";
  return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, each]) => `${JSON.stringify(key)}:${sorted(each)}`).join()}}`;
}
const hashes = new WeakMap<McpTool, string>();
/** Stands for exactly this tool: its name, what it says of itself and what it takes. */
export function toolHash(tool: McpTool): string {
  const known = hashes.get(tool);
  if (known !== undefined) return known;
  const { name, description, inputSchema } = tool;
  const hash = sha256(sorted({ name, description, inputSchema }));
  hashes.set(tool, hash);
  return hash;
}

type Call = Pick<ConnectorCall, "tool" | "at" | "ok" | "asked"> & { connectorId: string; conversationId: string };

/** What one person's MCP servers were used for. */
export class ConnectionHistory {
  readonly #db: Database;
  constructor(db: Database) { this.#db = db; }

  note({ connectorId, tool, conversationId, at, ok, asked }: Call): void {
    this.#db.transaction(() => {
      // The list is given out in parts that go by the time, so each call of a server has a time of its own.
      let time = at;
      while (this.#db.get("SELECT 1 AS one FROM connector_calls WHERE connector_id = ? AND at = ?", connectorId, time)) time = new Date(Date.parse(time) + 1).toISOString();
      // The conversation can have been deleted while the tool was at work.
      this.#db.run("INSERT INTO connector_calls (id, connector_id, tool, conversation_id, at, ok, asked) VALUES (?, ?, ?, (SELECT id FROM conversations WHERE id = ?), ?, ?::int = 1, ?::int = 1)", newId(), connectorId, tool, conversationId, time, Number(ok), Number(asked));
      this.#db.run("DELETE FROM connector_calls WHERE id IN (SELECT id FROM connector_calls ORDER BY at DESC, id DESC OFFSET ?)", callsKept);
    });
  }
  /** The newest first. With `before`, those that came earlier. */
  list(connectorId: string, before: string | undefined, limit: number): ConnectorCall[] {
    const rows = this.#db.all(
      `SELECT calls.id, calls.tool, calls.conversation_id, calls.at, calls.ok::int AS ok, calls.asked::int AS asked, conversations.title FROM connector_calls AS calls LEFT JOIN conversations ON conversations.id = calls.conversation_id
       WHERE calls.connector_id = ? AND calls.at < ? ORDER BY calls.at DESC LIMIT ?`,
      connectorId, before ?? "9999", limit,
    );
    return rows.map((row) => ({
      id: String(row.id), tool: String(row.tool), conversationId: row.conversation_id === null ? null : String(row.conversation_id), title: String(row.title ?? ""),
      at: String(row.at), ok: row.ok === 1, asked: row.asked === 1,
    }));
  }
  lastUsed(connectorId: string): string | null { return (this.#db.get("SELECT max(at) AS at FROM connector_calls WHERE connector_id = ?", connectorId)?.at as string | null | undefined) ?? null; }
  forget(connectorId: string): void { this.#db.run("DELETE FROM connector_calls WHERE connector_id = ?", connectorId); }
  forgetOld(): void { this.#db.run("DELETE FROM connector_calls WHERE at < ?", new Date(Date.now() - daysKept * 86_400_000).toISOString()); }
}
