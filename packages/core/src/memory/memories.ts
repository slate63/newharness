import type { Memory, MemoryProposal } from "@newharness/protocol";
import type { PrefixPart } from "../conversation/prefix.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import { type Embedder, fromBlob, toBlob } from "../knowledge/embedder.ts";
import { cosine, lexicalScores, mergeRankings, rankByScore, terms } from "../search/rank.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

const budget = 1000;
const longestMemory = 500;
export const memoryLine = ({ text, createdAt }: Pick<Memory, "text" | "createdAt">): string => `- ${text} (${createdAt.slice(0, 10)})`;
const withTitles = "SELECT m.*, c.title AS conversation_title FROM memories m LEFT JOIN conversations c ON c.id = m.conversation_id";

/** Things that look like credentials are never kept, even when the person or the model asks. */
const secrets = [
  /\b(sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abprs]|hf|AKIA|ASIA|AIza)[-_A-Za-z0-9]{12,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/,
  /\b(pass(word|code|phrase)?|secret|token|api[ _-]?key|pin|cvv|credential)s?\b\s*(is|are|:|=|for .{1,40} (is|:))\s*\S+/i, /\b(?:\d[ -]?){13,19}\b/, /\b\d{3}-\d{2}-\d{4}\b/, /\b[A-Za-z0-9+/]{40,}={0,2}\b/, /:\/\/[^\s/:@]+:[^\s/@]+@/,
];
export const looksSecret = (text: string): boolean => secrets.some((pattern) => pattern.test(text));

export class Memories {
  readonly #embedder: Embedder;
  constructor(embedder: Embedder) { this.#embedder = embedder; }

  #memory(row: Row): Memory {
    const conversationId = row.conversation_id === null ? null : String(row.conversation_id);
    return { id: String(row.id), version: Number(row.version), text: String(row.text), createdAt: String(row.created_at), conversationId, conversationTitle: String(row.conversation_title ?? "") };
  }
  list(space: UserSpace): Memory[] { return space.db.all(`${withTitles} ORDER BY m.created_at DESC, m.id DESC`).map((row) => this.#memory(row)); }

  add(space: UserSpace, given: string, conversationId: string | null): Memory {
    const text = given.replace(/\s+/g, " ").trim().slice(0, longestMemory);
    if (!text) throw new UserError("invalid", "Write something to remember.");
    if (looksSecret(text)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
    const same = space.db.get(`${withTitles} WHERE lower(m.text) = lower(?)`, text);
    if (same) return this.#memory(same);
    const id = newId();
    space.db.run("INSERT INTO memories (id, version, hash, updated_at, created_at, text, conversation_id) VALUES (?, 1, ?, ?, ?, ?, ?)", id, sha256(text), now(), now(), text, conversationId);
    return this.#memory(space.db.get(`${withTitles} WHERE m.id = ?`, id) as Row);
  }
  edit(space: UserSpace, id: string, text: string): Memory {
    if (looksSecret(text)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
    if (!space.db.run("UPDATE memories SET version = version + 1, text = ?, hash = ?, updated_at = ?, embedding = NULL, embedding_model = NULL WHERE id = ?", text.trim().slice(0, longestMemory), sha256(text), now(), id)) throw notFound("memory");
    return this.#memory(space.db.get(`${withTitles} WHERE m.id = ?`, id) as Row);
  }
  delete(space: UserSpace, id: string): void { if (!space.db.run("DELETE FROM memories WHERE id = ?", id)) throw notFound("memory"); }
  forgetEverything(space: UserSpace): void { space.db.transaction(() => { space.db.run("DELETE FROM memories"); space.db.run("DELETE FROM memory_proposals"); }); }

  /** Whether memory is on for this person and, if there is one, this project. */
  enabled(space: UserSpace, projectId: string | null, incognito: boolean): boolean {
    if (incognito || !space.settings().memory.enabled) return false;
    return projectId === null || space.db.get("SELECT memory FROM projects WHERE id = ?", projectId)?.memory === 1;
  }

  async search(space: UserSpace, query: string, count: number): Promise<Memory[]> {
    const rows = space.db.all(`${withTitles} ORDER BY m.created_at DESC, m.id DESC`);
    if (!rows.length) return [];
    const byWords = rankByScore(lexicalScores(query, rows.map((row) => String(row.text))));
    let byMeaning: number[] = [];
    const model = this.#embedder.model;
    if (model) {
      const stale = rows.filter((row) => row.embedding_model !== model);
      const made = stale.length ? await this.#embedder.embed(space.id, stale.map((row) => String(row.text)), "passage") : undefined;
      made?.vectors.forEach((vector, index) => {
        const row = stale[index] as Row;
        space.db.run("UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ? AND text = ?", toBlob(vector), made.model, String(row.id), String(row.text));
        (row as Record<string, unknown>).embedding = toBlob(vector);
        row.embedding_model = made.model;
      });
      const asked = await this.#embedder.embed(space.id, [query], "query", AbortSignal.timeout(20_000));
      if (asked) byMeaning = rows.map((row, index) => ({ index, score: row.embedding ? cosine(asked.vectors[0] as Float32Array, fromBlob(row.embedding)) : 0 })).filter((entry) => entry.score > 0.3).sort((a, b) => b.score - a.score).map((entry) => entry.index);
    }
    const found = mergeRankings([byWords, byMeaning], count).map((index) => String(rows[index]?.id));
    // The person may have deleted or changed some while the model was asked.
    const present = new Map(this.list(space).map((memory) => [memory.id, memory]));
    return found.flatMap((id) => present.get(id) ?? []);
  }

  /** The most relevant memories, then the newest, within the budget. */
  async background(space: UserSpace, projectId: string | null, incognito: boolean, topic: string): Promise<PrefixPart[]> {
    if (!this.enabled(space, projectId, incognito)) return [];
    const relevant = await this.search(space, topic, 40);
    const rest = this.list(space).filter((memory) => !relevant.some((entry) => entry.id === memory.id));
    const chosen: string[] = [];
    let room = budget - 60;
    for (const memory of [...relevant, ...rest]) {
      const line = memoryLine(memory);
      room -= estimateTokens(line) + 1;
      if (room < 0) break;
      chosen.push(line);
    }
    return chosen.length ? [{ name: "Memories", text: `<memories>\nThings the user agreed to have remembered from earlier conversations. Use them when they matter; do not list them back.\n${chosen.join("\n")}\n</memories>` }] : [];
  }

  // Proposals: nothing is kept until the person agrees, unless they turned approval off.

  propose(space: UserSpace, input: { scope: "project" | "everywhere"; projectId: string | null; text: string; conversationId: string; untrusted: boolean; reason: "model" | "review" }): "kept" | "waiting" | "secret" | "known" {
    const text = input.text.replace(/\s+/g, " ").trim().slice(0, longestMemory);
    if (!text || looksSecret(text)) return "secret";
    const known = input.scope === "everywhere"
      ? space.db.get("SELECT 1 AS one FROM memories WHERE lower(text) = lower(?)", text)
      : space.db.get("SELECT 1 AS one FROM projects WHERE id = ? AND strpos(notes, ?) > 0", input.projectId, text);
    if (known || space.db.get("SELECT 1 AS one FROM memory_proposals WHERE lower(text) = lower(?) AND scope = ?", text, input.scope)) return "known";
    if (!space.settings().memory.approval && !input.untrusted) { this.#keep(space, input.scope, input.projectId, text, input.conversationId); return "kept"; }
    space.db.run("INSERT INTO memory_proposals VALUES (?, ?, ?, ?, ?, ?, ?)", newId(), input.scope, input.scope === "project" ? input.projectId : null, text, input.conversationId, now(), input.reason);
    return "waiting";
  }
  #keep(space: UserSpace, scope: string, projectId: string | null, text: string, conversationId: string): void {
    if (scope === "everywhere") { this.add(space, text, conversationId); return; }
    const notes = String(space.db.get("SELECT notes FROM projects WHERE id = ?", projectId)?.notes ?? "");
    const next = `${notes.trimEnd()}${notes.trim() ? "\n" : ""}- ${text}\n`;
    space.db.run("UPDATE projects SET version = version + 1, hash = ?, updated_at = ?, notes = ? WHERE id = ?", sha256(next), now(), next, projectId);
  }
  proposals(space: UserSpace): MemoryProposal[] {
    return space.db.all("SELECT * FROM memory_proposals ORDER BY created_at").map((row) => ({ id: String(row.id), scope: row.scope as MemoryProposal["scope"], projectId: row.project_id === null ? null : String(row.project_id), text: String(row.text), conversationId: String(row.conversation_id), createdAt: String(row.created_at) }));
  }
  decide(space: UserSpace, id: string, accept: boolean, text?: string): MemoryProposal {
    const proposal = this.proposals(space).find((entry) => entry.id === id);
    if (!proposal) throw notFound("proposal");
    if (accept) {
      const wording = (text ?? proposal.text).trim();
      if (looksSecret(wording)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
      this.#keep(space, proposal.scope, proposal.projectId, wording, proposal.conversationId);
    }
    space.db.run("DELETE FROM memory_proposals WHERE id = ?", id);
    return proposal;
  }
}

/** Whether a reply drew on a memory: it repeats telling words of one that the person did not just type. */
export function reliedOnMemory(background: string, asked: string, reply: string): boolean {
  const block = /<memories>\n[^\n]*\n([\s\S]*?)<\/memories>/.exec(background)?.[1];
  if (!block) return false;
  const typed = new Set(terms(asked));
  const said = new Set(terms(reply));
  return block.split("\n").some((line) => {
    const telling = [...new Set(terms(line.replace(/\(\d{4}-\d\d-\d\d\)$/, "")))].filter((word) => !typed.has(word) && word !== "user");
    const shared = telling.filter((word) => said.has(word)).length;
    return shared >= 2 || (shared === 1 && telling.length <= 3);
  });
}
