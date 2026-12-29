import type { ModelRef, Research } from "@newharness/protocol";
import { notFound } from "../errors.ts";
import type { Row } from "../storage/database.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

type State = Research["state"];
export type ResearchStep = NonNullable<Research["step"]>;
export type StoredResearch = Omit<Research, "position"> & {
  /** It answers all the way through, whatever the chat is switched to meanwhile. */
  model: ModelRef;
  /** The person wants to see the plan before the work starts. */
  askFirst: boolean;
  /** The person wants the report now, from what there is. */
  finishNow: boolean;
  /** Since when it stands in the queue. */
  waitingSince: string;
  /** What the chat has still to be told. Kept until it stands there, because the database can go away in between. */
  say: string;
};
type Body = Omit<StoredResearch, "id" | "conversationId" | "state" | "createdAt">;

const stored = (row: Row): StoredResearch => ({ ...(JSON.parse(String(row.body)) as Body), id: String(row.id), conversationId: String(row.conversation_id), state: row.state as State, createdAt: String(row.created_at) });
const bodyOf = ({ id: _id, conversationId: _conversation, state: _state, createdAt: _at, ...body }: StoredResearch): string => JSON.stringify(body);

export function insertResearch({ db }: UserSpace, research: StoredResearch): void {
  db.run("INSERT INTO research (id, conversation_id, state, created_at, body) VALUES (?, ?, ?, ?, ?)", research.id, research.conversationId, research.state, research.createdAt, bodyOf(research));
}
export function readResearch({ db }: UserSpace, id: string): StoredResearch {
  const row = db.get("SELECT * FROM research WHERE id = ?", id);
  if (!row) throw notFound("research");
  return stored(row);
}
export function changeResearch(space: UserSpace, id: string, change: Partial<Omit<StoredResearch, "id" | "conversationId" | "createdAt">>): StoredResearch {
  const next = { ...readResearch(space, id), ...change };
  space.db.run("UPDATE research SET state = ?, body = ? WHERE id = ?", next.state, bodyOf(next), id);
  return next;
}
export const allResearch = ({ db }: UserSpace): StoredResearch[] => db.all("SELECT * FROM research ORDER BY created_at DESC, id").map(stored);
/** What the server has something to do for: work, or a word to the chat. */
export const openResearch = ({ db }: UserSpace): StoredResearch[] =>
  // The question and the reports are free text, which PostgreSQL may refuse as JSON.
  db.all(`SELECT * FROM research WHERE state IN ('planning', 'queued', 'running') OR strpos(body, '"say":""') = 0 ORDER BY created_at, id`).map(stored)
    .filter(({ state, say }) => ["planning", "queued", "running"].includes(state) || say);
/** Those that wait for their turn, the next one first. */
export const queueOf = ({ db }: UserSpace): StoredResearch[] =>
  db.all("SELECT * FROM research WHERE state = 'queued'").map(stored).sort((a, b) => (a.waitingSince < b.waitingSince ? -1 : a.waitingSince > b.waitingSince ? 1 : a.id < b.id ? -1 : 1));
export const atWork = ({ db }: UserSpace): number => Number(db.get("SELECT count(*) AS count FROM research WHERE state = 'running'")?.count);

/** What a finished piece gave. The wrapping keeps apart a piece that gave nothing and one that is missing. */
export function readPiece({ db }: UserSpace, id: string, step: ResearchStep, key: string): { value?: unknown } | undefined {
  const row = db.get("SELECT body FROM research_pieces WHERE research_id = ? AND step = ? AND key = ?", id, step, key);
  return row && (JSON.parse(String(row.body)) as { value?: unknown });
}
/** One that is done anew takes the place of the old one, and the time of both counts. */
export function keepPiece({ db }: UserSpace, id: string, step: ResearchStep, key: string, body: string, ms: number): void {
  db.run(
    "INSERT INTO research_pieces (research_id, step, key, body, ms, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (research_id, step, key) DO UPDATE SET body = excluded.body, ms = research_pieces.ms + excluded.ms, at = excluded.at",
    id, step, key, body, ms, now());
}
export const workedMs = ({ db }: UserSpace, id: string): number => Number(db.get("SELECT coalesce(sum(ms), 0) AS ms FROM research_pieces WHERE research_id = ?", id)?.ms);
