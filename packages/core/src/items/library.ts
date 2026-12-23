import { basename } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import type { Attachment, LibraryEntry, ParsedParams, Result } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { Row, Value } from "../storage/database-config.ts";
import { timeHead, timeOf } from "../storage/ids.ts";
import { fold, queryWord, wordsOf } from "../storage/words.ts";
import type { UserSpace } from "../users/space.ts";

const perPage = 50;
/** One more than a page tells whether there is another. */
const wanted = perPage + 1;
/** So many files are read at once where some of them may not count. */
const batch = 500;

type Condition = { sql: string; values: Value[] };
/** Where an entry stands: by the time of its last change, then by its id. Both are compared as plain characters, here and in the database. */
type Place = { at: string; id: string };
type File = Extract<LibraryEntry, { kind: "file" }>;
type FileRow = Place & { name: string; row: Row };
/** One kind of file: the next ones after a place, and those of them that are still there as they are shown. */
type Source = { read: (after: Place | undefined, limit: number) => FileRow[]; show: (files: FileRow[]) => File[] };
type Ordered = Place & ({ file: File } | { row: Row });

const always: Condition = { sql: "TRUE", values: [] };
const joined = (...conditions: Condition[]): Condition => ({ sql: conditions.map(({ sql }) => `(${sql})`).join(" AND "), values: conditions.flatMap(({ values }) => values) });
const newestFirst = (a: Place, b: Place): number => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.id < b.id ? 1 : -1);
const later = (time: string, id: string, after: Place | undefined): Condition => (after ? { sql: `(${time} COLLATE "C", ${id} COLLATE "C") < (?, ?)`, values: [after.at, after.id] } : always);
const inOrder = (time: string, id: string, limit: number): string => `ORDER BY ${time} COLLATE "C" DESC, ${id} COLLATE "C" DESC LIMIT ${limit}`;
const ofProject = (column: string, projectId: string | null | undefined): Condition => (projectId === undefined ? always : { sql: `${column} IS NOT DISTINCT FROM ?`, values: [projectId] });
/** Not read as JSON by the database, which refuses some characters that may stand in it. Inside a text the quotation marks would be escaped. */
const notHelpers: Condition = { sql: `c.body NOT LIKE '%"parentId":"%'`, values: [] };

function placeIn(after: string): Place {
  const [, at, id] = /^([-+\dTZ:.]{20,30})\/([0-9a-z]{1,64})$/.exec(after) ?? [];
  if (!at || !id || Number.isNaN(Date.parse(at))) throw new UserError("invalid", "That is no place in the library.");
  return { at, id };
}

function sourcesOf(s: Services, space: UserSpace, projectId: string | null | undefined): Source[] {
  const { db } = space;
  const ofChats = joined(notHelpers, ofProject("c.project_id", projectId));
  const chatOf = (row: Row) => ({ conversationId: String(row.conversation_id), chat: String(row.chat), projectId: row.project_id as string | null });
  const attached = ({ row }: FileRow): Attachment => JSON.parse(String(row.body)) as Attachment;
  return [
    {
      read: (after, limit) => {
        // The id holds the time. A year of more than four digits sorts before all others, so no attachment comes after it.
        const place = after && { at: timeHead(/^\d/.test(after.at) ? Date.parse(after.at) : 0), id: after.id };
        const { sql, values } = joined(ofChats, later("left(a.id, 9)", "a.id", place));
        return db.all(`SELECT a.id, a.body, a.conversation_id, c.title AS chat, c.project_id FROM attachments a JOIN conversations c ON c.id = a.conversation_id WHERE ${sql} ORDER BY a.id COLLATE "C" DESC LIMIT ${limit}`, ...values)
          .map((row) => ({ id: String(row.id), at: timeOf(String(row.id)), name: (JSON.parse(String(row.body)) as Attachment).name, row }));
      },
      show: (files) => files.map((file) => { const { mediaType, bytes } = attached(file); return { kind: "file", source: "attachment", id: file.id, name: file.name, mediaType, bytes, at: file.at, ...chatOf(file.row) }; }),
    },
    {
      read: (after, limit) => {
        const { sql, values } = joined(ofProject("f.project_id", projectId), later("f.added_at", "f.id", after));
        return db.all(`SELECT f.id, f.project_id, f.name, f.media_type, f.bytes, f.added_at FROM project_files f WHERE ${sql} ${inOrder("f.added_at", "f.id", limit)}`, ...values)
          .map((row) => ({ id: String(row.id), at: String(row.added_at), name: String(row.name), row }));
      },
      show: (files) => files.map(({ id, at, name, row }) => ({ kind: "file", source: "project", id, name, mediaType: String(row.media_type), bytes: Number(row.bytes), at, conversationId: null, chat: "", projectId: String(row.project_id) })),
    },
    {
      read: (after, limit) => {
        const { sql, values } = joined(ofChats, later("m.changed_at", "m.id", after));
        return db.all(`SELECT m.*, c.title AS chat, c.project_id FROM made_files m JOIN conversations c ON c.id = m.conversation_id WHERE ${sql} ${inOrder("m.changed_at", "m.id", limit)}`, ...values)
          .map((row) => ({ id: String(row.id), at: String(row.changed_at), name: basename(String(row.path)), row }));
      },
      show: (files) => {
        const present = new Map(s.spaces.made.present(space, files.map(({ row }) => row)).map((file) => [file.id, file]));
        return files.flatMap(({ id, at, row }) => { const file = present.get(id); return file ? [{ kind: "file" as const, source: "made" as const, id, name: file.name, mediaType: file.mediaType, bytes: file.bytes, at, ...chatOf(row) }] : []; });
      },
    },
  ];
}

/** Goes on until there are enough, because a name may not match and a file can be gone. */
async function filesOf(source: Source, name: string, after: Place | undefined): Promise<File[]> {
  const found: File[] = [];
  let from = after;
  for (let limit = name ? batch : wanted; ; limit = batch) {
    const rows = source.read(from, limit);
    found.push(...source.show(name ? rows.filter((file) => fold(file.name).includes(name)) : rows));
    from = rows.at(-1);
    if (found.length >= wanted || rows.length < limit) return found.slice(0, wanted);
    await breathe();
  }
}

/** With every word, the last one perhaps unfinished; where no item has them, with exactly these characters. That is asked without the place, or a later page would look in another way than the first. */
function matching(space: UserSpace, query: string, among: Condition): Condition {
  if (!query) return always;
  const words = wordsOf(query);
  if (words.length && !/[^\p{L}\p{N}\s]/u.test(query)) {
    const byWords: Condition = { sql: "t.words @@ ?::tsquery", values: [words.map((word, index) => queryWord(word, index === words.length - 1)).join(" & ")] };
    const { sql, values } = joined(among, byWords);
    if (space.db.get(`SELECT 1 AS one FROM panel_items i JOIN conversations c ON c.id = i.conversation_id JOIN panel_texts t ON t.item_id = i.id WHERE ${sql} LIMIT 1`, ...values)) return byWords;
  }
  return query.length >= 3 ? { sql: "strpos(t.folded, ?) > 0", values: [query] } : { sql: "FALSE", values: [] };
}
function itemsOf(space: UserSpace, query: string, among: Condition, after: Place | undefined): Ordered[] {
  const { sql, values } = joined(among, matching(space, query, among), later("i.updated_at", "i.id", after));
  return space.db.all(
    `SELECT i.id, i.updated_at, coalesce(t.start, '') AS start, c.title AS chat, c.project_id, CASE WHEN c.body LIKE '%"shelf":true%' THEN 1 ELSE 0 END AS kept
     FROM panel_items i JOIN conversations c ON c.id = i.conversation_id LEFT JOIN panel_texts t ON t.item_id = i.id WHERE ${sql} ${inOrder("i.updated_at", "i.id", wanted)}`, ...values)
    .map((row) => ({ id: String(row.id), at: String(row.updated_at), row }));
}

/**
 * Everything of one person that is not in an incognito chat, which has tables of its own that nobody asks here. Each source gives a page and one more,
 * and the newest of them all make the page.
 */
export async function listLibrary(s: Services, space: UserSpace, { query = "", kinds, projectId, item: wantedItem, after }: ParsedParams<"library.list">): Promise<Result<"library.list">> {
  const place = after === undefined ? undefined : placeIn(after);
  if (projectId) s.projects.get(space, projectId);
  const looked = fold(query.trim());
  const found: Ordered[] = [];
  if (wantedItem === undefined && (!kinds || kinds.includes("file"))) {
    for (const source of sourcesOf(s, space, projectId)) found.push(...(await filesOf(source, looked, place)).map((file) => ({ id: file.id, at: file.at, file })));
  }
  // After the last wait, so that no item can be removed before it is shown.
  const ofKinds: Condition = kinds ? { sql: "i.type IN (SELECT json_array_elements_text(?::json))", values: [JSON.stringify(kinds)] } : always;
  const ofId: Condition = wantedItem === undefined ? always : { sql: "i.id = ?", values: [wantedItem] };
  found.push(...itemsOf(space, looked, joined(notHelpers, ofProject("c.project_id", projectId), ofKinds, ofId), place));
  const page = found.sort(newestFirst).slice(0, perPage);
  const last = page.at(-1);
  const items = s.panel.several(space, page.flatMap((entry) => ("row" in entry ? [entry.id] : [])));
  const entries = page.flatMap((entry): LibraryEntry[] => {
    if ("file" in entry) return [entry.file];
    const { id, row } = entry;
    const item = items.get(id);
    return item ? [{ kind: "item", item, start: String(row.start), chat: String(row.chat), projectId: row.project_id as string | null, kept: row.kept === 1 }] : [];
  });
  return { entries, next: last && found.length > perPage ? `${last.at}/${last.id}` : null };
}
