import { UserError } from "../errors.ts";
import type { Panel } from "../panel/panel.ts";
import type { Database } from "../storage/database.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

/** What a page keeps: a name and its value. Always pairs and a `Map`, never an object, so that a name like `__proto__` is one like any other. */
export type Entry = [name: string, value: string];
/** A value of null takes the name away. */
export type EntryChange = [name: string, value: string | null];

const mostNames = 100;
const longestName = 200;
const longestValue = 100_000;
/** Names and values of one item together, in characters. */
const mostOfItem = 256_000;
/** Of all pages of a person together, counted as it is stored. */
const mostOfPerson = 20_000_000;
const savesAMinute = 60;

/** Whether the source of a page holds a password field: `type=password`, in any quoting. A script can still build one later, which this cannot see. */
export function hasPasswordField(source: string): boolean {
  return /type\s*=\s*(?:\\?["'`])?\s*password(?![\w-])/i.test(source);
}

export const passwordHere = "This page has a password field, so nothing entered is kept.";
/** Why nothing that is entered in this version of a page is kept, or nothing when it is. */
export function keepsNot(panel: Panel, space: UserSpace, conversationId: string, id: string, version: number | undefined): string {
  const newest = panel.content(space, conversationId, id);
  // The server refuses to keep anything as long as the newest version has such a field.
  if (hasPasswordField(newest.content)) return passwordHere;
  if (version === undefined || version === newest.version) return "";
  return hasPasswordField(panel.content(space, conversationId, id, version).content) ? passwordHere : "Entries in an older version are not kept.";
}

function parse(body: unknown): Map<string, string> {
  const values = new Map<string, string>();
  let list: unknown;
  try { list = JSON.parse(String(body)); } catch { return values; }
  if (!Array.isArray(list)) return values;
  for (const pair of list as unknown[]) {
    if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") values.set(pair[0], pair[1]);
  }
  return values;
}
const sizeOf = (db: Database, but: string): number => Number(db.get("SELECT coalesce(sum(length(body)), 0)::bigint AS size FROM panel_data WHERE item_id <> ?", but)?.size ?? 0);
const dbOf = (space: UserSpace, conversationId: string): Database => space.storeFor(conversationId).db;

/** When each item was saved in the last minute, for each server of this process. */
const saved = new WeakMap<Panel, Map<string, number[]>>();
function tooOften(panel: Panel, id: string): boolean {
  const all = saved.get(panel) ?? new Map<string, number[]>();
  saved.set(panel, all);
  const since = Date.now() - 60_000;
  if (all.size > 1000) for (const [each, times] of all) if (!times.some((time) => time > since)) all.delete(each);
  const times = (all.get(id) ?? []).filter((time) => time > since);
  if (times.length >= savesAMinute) { all.set(id, times); return true; }
  all.set(id, [...times, Date.now()]);
  return false;
}

/** What was entered in a page, in the order it was first saved. An item of another type has nothing. */
export function entriesOf(panel: Panel, space: UserSpace, conversationId: string, id: string): { values: Entry[]; revision: number } {
  panel.get(space, conversationId, id);
  const row = dbOf(space, conversationId).get("SELECT body, revision FROM panel_data WHERE item_id = ?", id);
  return row ? { values: [...parse(row.body)], revision: Number(row.revision) } : { values: [], revision: 0 };
}

/**
 * Merges the changes into what is kept, name by name, so that two open pages of one item do not undo each other. All of it is kept or nothing.
 * It checks every limit itself, whatever the page's own script checked.
 */
export function saveEntries(panel: Panel, space: UserSpace, conversationId: string, id: string, changes: readonly EntryChange[]): { revision: number; changes: EntryChange[] } {
  const { type } = panel.get(space, conversationId, id);
  if (type !== "html") throw new UserError("invalid", "Only a page keeps what is entered in it.");
  if (tooOften(panel, id)) throw new UserError("refused", "This page saves too often. Try again in a minute.");
  if (hasPasswordField(panel.content(space, conversationId, id).content)) throw new UserError("refused", passwordHere);
  const db = dbOf(space, conversationId);
  return db.transaction(() => {
    const row = db.get("SELECT body, revision FROM panel_data WHERE item_id = ?", id);
    const before = row ? String(row.body) : "[]";
    const values = parse(before);
    for (const [name, value] of changes) {
      if (name.length > longestName || (value !== null && value.length > longestValue)) throw new UserError("invalid", "A name has at most 200 characters and a value at most 100,000.");
      if (value === null) values.delete(name); else values.set(name, value);
    }
    if (values.size > mostNames) throw new UserError("refused", "A page keeps at most 100 names.");
    let characters = 0;
    for (const [name, value] of values) characters += name.length + value.length;
    if (characters > mostOfItem) throw new UserError("refused", "A page keeps at most 256,000 characters.");
    const body = JSON.stringify([...values]);
    const revision = Number(row?.revision ?? 0) + 1;
    if (body.length > before.length) {
      // Those of an incognito chat are in memory, in tables of their own.
      const others = sizeOf(db, id) + (db.schema === space.db.schema ? 0 : sizeOf(space.db, id));
      if (others + body.length > mostOfPerson) throw new UserError("refused", "Pages keep too much already. Clear what was entered in one of them.");
    }
    db.run("INSERT INTO panel_data (item_id, body, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET body = excluded.body, revision = excluded.revision, updated_at = excluded.updated_at", id, body, revision, now());
    return { revision, changes: changes.map(([name, value]): EntryChange => [name, value]) };
  });
}

/** Forgets everything entered in an item. The changes name what went, or nothing was there. */
export function clearEntries(panel: Panel, space: UserSpace, conversationId: string, id: string): { revision: number; changes: EntryChange[] } | undefined {
  panel.get(space, conversationId, id);
  const db = dbOf(space, conversationId);
  return db.transaction(() => {
    const row = db.get("SELECT body, revision FROM panel_data WHERE item_id = ?", id);
    const names = row ? [...parse(row.body).keys()] : [];
    if (!row || !names.length) return undefined;
    const revision = Number(row.revision) + 1;
    db.run("UPDATE panel_data SET body = '[]', revision = ?, updated_at = ? WHERE item_id = ?", revision, now(), id);
    return { revision, changes: names.map((name): EntryChange => [name, null]) };
  });
}

/**
 * The source of a page with what was entered in it, for a file that is opened without the app. The script stands directly after the doctype, or at the
 * very start, so that it runs before the page's own. It fills only names that hold nothing yet.
 */
export function withEntered(source: string, values: readonly Entry[]): string {
  if (!values.length) return source;
  // Nothing in the data can close the script or pass for markup.
  const data = JSON.stringify(values).replace(/[<>&\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const script = `<script>(function(){try{var d=${data};for(var i=0;i<d.length;i++)if(localStorage.getItem(d[i][0])===null)localStorage.setItem(d[i][0],d[i][1]);}catch(e){}})();</script>`;
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(source)?.[0] ?? "";
  return `${doctype}${script}${source.slice(doctype.length)}`;
}
