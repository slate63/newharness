import type { Memory, MemoryProposal } from "@newharness/protocol";
import type { PrefixPart } from "../conversation/prefix.ts";
import type { NotesFrom } from "../helpers/kinds.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import { type Embedded, type Embedder, fromBlob, toBlob } from "../knowledge/embedder.ts";
import { priority } from "../models/queue.ts";
import { cosine, lexicalScores, mergeRankings, rankByScore, terms } from "../search/rank.ts";
import { isOwned, nobodyThere } from "../starts/present.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { clean, joined, longestMemory, timeOf, wording } from "./text.ts";

const budget = 1000;
/** One person keeps no more. Whoever has more already keeps them. */
const most = 2000;
/** Vectors made in one go in the background, and in all while somebody waits. */
const [perBatch, whileWaiting] = [32, 64];
const withTitles = "SELECT m.*, c.title AS conversation_title FROM memories m LEFT JOIN conversations c ON c.id = m.conversation_id";

/** Things that look like credentials are never kept, even when the person or the model asks. */
const secrets = [
  /\b(sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abprs]|hf|AKIA|ASIA|AIza)[-_A-Za-z0-9]{12,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/,
  /\b(pass(word|code|phrase)?|secret|token|api[ _-]?key|pin|cvv|credential)s?\b\s*(is|are|:|=|for .{1,40} (is|:))\s*\S+/i, /\b(?:\d[ -]?){13,19}\b/, /\b\d{3}-\d{2}-\d{4}\b/, /\b[A-Za-z0-9+/]{40,}={0,2}\b/, /:\/\/[^\s/:@]+:[^\s/@]+@/,
];
export const looksSecret = (text: string): boolean => secrets.some((pattern) => pattern.test(text));

/** What the notes of one helper may take. */
const mostNotes = 1000;
export const notesTooLong = (notes: string): boolean => estimateTokens(notes) > mostNotes;

const tooMany = () => new UserError("refused", "You have 2,000 memories, the most this server keeps. Delete some first.");
/** What speaks against keeping a line of a list. Nothing is cut short, because the person agreed to the whole line. */
function against(text: string): UserError | undefined {
  if (!text) return new UserError("invalid", "There is nothing in this line.");
  if (looksSecret(text)) return new UserError("refused", "Looks like a password, so it is not kept.");
  return text.length > longestMemory ? new UserError("invalid", "Too long. Shorten it to 500 characters.") : undefined;
}

export class Memories {
  readonly #embedder: Embedder;
  /** Whose missing vectors are being made in the background. */
  readonly #filling = new Set<string>();
  constructor(embedder: Embedder) { this.#embedder = embedder; }

  #memory(row: Row): Memory {
    const conversationId = row.conversation_id === null ? null : String(row.conversation_id);
    return {
      id: String(row.id), version: Number(row.version), text: String(row.text), createdAt: String(row.created_at), conversationId, conversationTitle: String(row.conversation_title ?? ""),
      source: row.source === null ? null : String(row.source), importId: row.import_id === null ? null : String(row.import_id),
    };
  }
  list(space: UserSpace): Memory[] { return space.db.all(`${withTitles} ORDER BY m.created_at DESC, m.id DESC`).map((row) => this.#memory(row)); }

  #count(space: UserSpace): number { return Number(space.db.get("SELECT count(*) AS count FROM memories")?.count); }

  add(space: UserSpace, given: string, conversationId: string | null): Memory {
    const text = joined(given).slice(0, longestMemory);
    if (!text) throw new UserError("invalid", "Write something to remember.");
    if (looksSecret(text)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
    const same = space.db.get(`${withTitles} WHERE lower(m.text) = lower(?)`, text);
    if (same) return this.#memory(same);
    if (this.#count(space) >= most) throw tooMany();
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

  /** Keeps a list that the person looked through. Sending it is their consent, so it holds only what they chose. All of it is written, or nothing. */
  bringOver(space: UserSpace, from: string, items: readonly { text: string; at?: string | null | undefined }[]): { importId: string; kept: number; known: number; refused: { text: string; why: string }[] } {
    const source = clean(from).toWellFormed();
    if (!source) throw new UserError("invalid", "Say where the list is from.");
    const importId = newId();
    const at = now();
    return space.db.transaction(() => {
      const there = new Set(space.db.all("SELECT text FROM memories").map((row) => wording(String(row.text))));
      const refused: { text: string; why: string }[] = [];
      const rows: { id: string; hash: string; created_at: string; text: string }[] = [];
      for (const item of items) {
        const text = clean(item.text).toWellFormed();
        const problem = against(text);
        if (problem) { refused.push({ text: item.text, why: problem.message }); continue; }
        if (there.has(wording(text))) continue;
        there.add(wording(text));
        rows.push({ id: newId(), hash: sha256(text), created_at: (item.at && timeOf(item.at)) || at, text });
      }
      if (rows.length && this.#count(space) + rows.length > most) throw tooMany();
      // One statement for all, because everybody waits for the database.
      if (rows.length) space.db.run(`INSERT INTO memories (id, version, hash, updated_at, created_at, text, source, import_id)
        SELECT id, 1, hash, ?, created_at, text, ?, ? FROM json_to_recordset(?) AS given(id TEXT, hash TEXT, created_at TEXT, text TEXT)`, at, source, importId, JSON.stringify(rows));
      return { importId, kept: rows.length, known: items.length - refused.length - rows.length, refused };
    });
  }
  /** Removes what came with one list. What was edited since is the person's own by now, and stays. */
  takeBack(space: UserSpace, importId: string): { removed: number; left: number } {
    return space.db.transaction(() => {
      const removed = space.db.run("DELETE FROM memories WHERE import_id = ? AND version = 1", importId);
      return { removed, left: Number(space.db.get("SELECT count(*) AS count FROM memories WHERE import_id = ?", importId)?.count) };
    });
  }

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
      const stale = rows.filter((row) => row.embedding_model !== model).slice(0, whileWaiting);
      const made = stale.length ? await this.#embedder.embed(space.id, stale.map((row) => String(row.text)), "passage") : undefined;
      if (made) this.#keepVectors(space, stale, made);
      const asked = await this.#embedder.embed(space.id, [query], "query", AbortSignal.timeout(20_000));
      if (asked) byMeaning = rows.map((row, index) => ({ index, score: row.embedding && row.embedding_model === asked.model ? cosine(asked.vectors[0] as Float32Array, fromBlob(row.embedding)) : 0 })).filter((entry) => entry.score > 0.3).sort((a, b) => b.score - a.score).map((entry) => entry.index);
    }
    const found = mergeRankings([byWords, byMeaning], count).map((index) => String(rows[index]?.id));
    // The person may have deleted or changed some while the model was asked.
    const present = new Map(this.list(space).map((memory) => [memory.id, memory]));
    return found.flatMap((id) => present.get(id) ?? []);
  }

  /** Only for texts that are still the same. A memory that was deleted meanwhile stays deleted. */
  #keepVectors(space: UserSpace, rows: Row[], made: Embedded): void {
    made.vectors.forEach((vector, index) => {
      const row = rows[index] as Row;
      space.db.run("UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ? AND text = ?", toBlob(vector), made.model, String(row.id), String(row.text));
      (row as Record<string, unknown>).embedding = toBlob(vector);
      row.embedding_model = made.model;
    });
  }
  /** Makes the vectors that are missing, a few at a time and after everything a person waits for. What is not made here, a search makes. */
  async fillVectors(space: UserSpace, signal: AbortSignal): Promise<void> {
    if (this.#filling.has(space.id)) return;
    this.#filling.add(space.id);
    try {
      for (let model = this.#embedder.model; model && !signal.aborted && space.settings().memory.enabled; model = this.#embedder.model) {
        const rows = space.db.all("SELECT id, text FROM memories WHERE embedding_model IS DISTINCT FROM ? ORDER BY created_at DESC, id DESC LIMIT ?", model, perBatch);
        const made = rows.length ? await this.#embedder.embed(space.id, rows.map((row) => String(row.text)), "passage", AbortSignal.any([signal, AbortSignal.timeout(300_000)]), priority.utility) : undefined;
        if (!made || signal.aborted) return;
        this.#keepVectors(space, rows, made);
      }
    } finally { this.#filling.delete(space.id); }
  }

  /** The most relevant memories, then the newest, within the budget. */
  async background(space: UserSpace, projectId: string | null, incognito: boolean, topic: string): Promise<PrefixPart[]> {
    if (!this.enabled(space, projectId, incognito)) return [];
    const relevant = await this.search(space, topic, 40);
    const rest = this.list(space).filter((memory) => !relevant.some((entry) => entry.id === memory.id));
    const chosen: { name: string; text: string }[] = [];
    let room = budget - 60;
    for (const memory of [...relevant, ...rest]) {
      const line = `- ${memory.text} (${memory.createdAt.slice(0, 10)})`;
      room -= estimateTokens(line) + 1;
      if (room < 0) break;
      chosen.push({ name: memory.text, text: line });
    }
    return chosen.length ? [{ name: "Memories", text: `<memories>\nThings the user agreed to have remembered from earlier conversations. Use them when they matter; do not list them back.\n${chosen.map((line) => line.text).join("\n")}\n</memories>`, items: chosen }] : [];
  }

  // Proposals: nothing is kept until the person agrees, unless they turned approval off.

  propose(space: UserSpace, input: { scope: "project" | "everywhere"; projectId: string | null; text: string; conversationId: string; untrusted: boolean; reason: "model" | "review" }): "kept" | "waiting" | "secret" | "known" {
    const text = joined(input.text).slice(0, longestMemory);
    if (!text || looksSecret(text)) return "secret";
    const known = input.scope === "everywhere"
      ? space.db.get("SELECT 1 AS one FROM memories WHERE lower(text) = lower(?)", text)
      : space.db.get("SELECT 1 AS one FROM projects WHERE id = ? AND strpos(notes, ?) > 0", input.projectId, text);
    if (known || space.db.get("SELECT 1 AS one FROM memory_proposals WHERE lower(text) = lower(?) AND scope = ? AND helper_id IS NULL", text, input.scope)) return "known";
    // Where there is no more room it waits as a card, so that the person learns why.
    const fits = input.scope === "project" || this.#count(space) < most;
    // Work that began by itself, or that a feature had done, never decides what is remembered.
    const unseen = !space.has(input.conversationId) || nobodyThere(space, input.conversationId) || isOwned(space, input.conversationId);
    if (!space.settings().memory.approval && !input.untrusted && !unseen && fits) { this.#keep(space, input.scope, input.projectId, text, input.conversationId); return "kept"; }
    space.db.run("INSERT INTO memory_proposals (id, scope, project_id, text, conversation_id, created_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?)", newId(), input.scope, input.scope === "project" ? input.projectId : null, text, input.conversationId, now(), input.reason);
    return "waiting";
  }
  /** A note for a helper's next runs. It always waits, also when approval is off, because it would act in every later run. */
  proposeNote(space: UserSpace, input: { helperId: string; text: string; conversationId: string; from: NotesFrom | "" }): "waiting" | "secret" | "known" | "gone" {
    const text = joined(input.text).slice(0, longestMemory);
    if (!text || looksSecret(text)) return "secret";
    const helper = space.db.get("SELECT notes FROM helpers WHERE id = ?", input.helperId);
    if (!helper) return "gone";
    if (String(helper.notes).split("\n").includes(`- ${text}`) || space.db.get("SELECT 1 AS one FROM memory_proposals WHERE lower(text) = lower(?) AND helper_id = ?", text, input.helperId)) return "known";
    space.db.run("INSERT INTO memory_proposals (id, scope, project_id, text, conversation_id, created_at, reason, helper_id, notes_from) VALUES (?, 'everywhere', NULL, ?, ?, ?, 'model', ?, ?)", newId(), text, input.conversationId, now(), input.helperId, input.from);
    return "waiting";
  }
  /** Puts an accepted note with the helper. What it was written after stays known, also when the person changed the words. */
  #keepNote(space: UserSpace, proposalId: string, given: string): void {
    const row = space.db.get("SELECT h.id, h.name, h.notes, h.notes_from, p.notes_from AS came_from FROM memory_proposals p JOIN helpers h ON h.id = p.helper_id WHERE p.id = ?", proposalId) as Row;
    const notes = String(row.notes);
    const next = `${notes.trimEnd()}${notes.trim() ? "\n" : ""}- ${joined(given)}`;
    if (notesTooLong(next)) throw new UserError("refused", `The notes of ${String(row.name)} are full. Shorten them first.`);
    const from = [row.notes_from, row.came_from];
    space.db.run("UPDATE helpers SET version = version + 1, updated_at = ?, notes = ?, notes_from = ? WHERE id = ?", now(), next, from.includes("web") ? "web" : from.includes("outside") ? "outside" : "", String(row.id));
  }
  #keep(space: UserSpace, scope: string, projectId: string | null, text: string, conversationId: string): void {
    if (scope === "everywhere") { this.add(space, text, conversationId); return; }
    const notes = String(space.db.get("SELECT notes FROM projects WHERE id = ?", projectId)?.notes ?? "");
    const next = `${notes.trimEnd()}${notes.trim() ? "\n" : ""}- ${text}\n`;
    space.db.run("UPDATE projects SET version = version + 1, hash = ?, updated_at = ?, notes = ? WHERE id = ?", sha256(next), now(), next, projectId);
  }
  proposals(space: UserSpace): MemoryProposal[] {
    return space.db.all("SELECT p.*, h.name AS helper FROM memory_proposals p LEFT JOIN helpers h ON h.id = p.helper_id ORDER BY p.created_at").map((row) => ({ id: String(row.id), scope: row.scope as MemoryProposal["scope"], projectId: row.project_id === null ? null : String(row.project_id), text: String(row.text), conversationId: String(row.conversation_id), createdAt: String(row.created_at), ...(row.helper === null ? {} : { helper: String(row.helper) }) }));
  }
  decide(space: UserSpace, id: string, accept: boolean, text?: string): MemoryProposal {
    const proposal = this.proposals(space).find((entry) => entry.id === id);
    if (!proposal) throw notFound("proposal");
    if (accept) {
      const wording = (text ?? proposal.text).trim();
      if (looksSecret(wording)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
      if (proposal.helper) this.#keepNote(space, id, wording);
      else this.#keep(space, proposal.scope, proposal.projectId, wording, proposal.conversationId);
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
