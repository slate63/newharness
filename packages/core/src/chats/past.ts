import type { ConversationEvent } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { holdsOutsideText } from "../conversation/outside-text.ts";
import { asSource } from "../conversation/source.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { wall } from "../notices/quiet.ts";
import { lexicalScores, terms } from "../search/rank.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { today } from "../storage/settings.ts";
import { fold, queryWord, unfoldedPlace, wordsOf } from "../storage/words.ts";
import type { UserSpace } from "../users/space.ts";
import { type Period, readPeriod } from "./when.ts";

export type Passage = { eventId: string | null; who: "title" | "user" | "assistant"; at: string; line: number; text: string };
/** `at`: the time of what was found in it. `foreign`: it holds text that the person did not write. */
export type FoundChat = { id: string; title: string; path: string; at: string; archived: boolean; foreign: boolean; passages: Passage[] };

const day = 86_400_000;
/** The database is waited for by everybody, so each step of a search has an end. */
const most = { query: 1000, terms: 12, counted: 5000, rows: 400, characters: 20_000, branches: 15, chats: 5, chatsInTime: 8, passages: 2, passage: 240, opening: 200, line: 500 };
/** From this many letters on, a word also matches longer ones that begin with it. */
const begins = 4;
const titleCounts = 3;

// What may be found and read

/** A chat that is kept, or nothing. */
function stored(space: UserSpace, id: string): StoredConversation | undefined {
  try { return space.conversations.get(id); } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
}
/** The chat that asks: for a helper the one it works for. Nothing when that one is incognito or gone. */
function askingChat(space: UserSpace, from: StoredConversation): StoredConversation | undefined {
  let chat = stored(space, from.id);
  while (chat?.parentId && !chat.incognito) chat = stored(space, chat.parentId);
  return chat?.incognito ? undefined : chat;
}

type Replaced = { before: string; seq: number; carried: string[] };
/** What a summary has taken the place of, so the model does not have it any more. `carried`: messages that it is sent again as they were. */
function replacedIn(space: UserSpace, id: string): Replaced | undefined {
  const store = space.conversations, path = store.path(id);
  const last = path.findLast((event) => event.kind === "prefix");
  if (!last) return undefined;
  const body = store.prefix(last.id);
  const start = path.find((event) => event.id === (body.since ?? last.id));
  return start?.kind === "prefix" && start.body.reason === "compaction" ? { before: start.id, seq: start.seq, carried: [body.carries ?? []].flat() } : undefined;
}

type Shown = { id: string; message: boolean; at: string; private: boolean };
/** The branch that is shown, oldest first, without what its messages say. */
function shownBranch(space: UserSpace, id: string): Shown[] {
  // JSON escapes quotation marks inside a text, so this can only be the mark on an attachment.
  const fields = `e.id, e.parent_id, e.kind, e.at, CASE WHEN e.kind = 'user' AND e.body LIKE '%"private":true%' THEN 1 ELSE 0 END`;
  return space.conversations.db.all(
    `WITH RECURSIVE branch(id, parent_id, kind, at, private, depth) AS (
       SELECT ${fields}, 0 FROM conversations c JOIN events e ON e.id = c.head WHERE c.id = ?
       UNION ALL SELECT ${fields}, depth + 1 FROM events e JOIN branch b ON e.id = b.parent_id
     ) SELECT id, kind, at, private FROM branch ORDER BY depth DESC`, id,
  ).map((row) => ({ id: String(row.id), message: row.kind === "user" || row.kind === "assistant", at: String(row.at), private: row.private === 1 }));
}

type Look = { chat: StoredConversation; branch: Shown[] };
/** A chat that may be looked at, with what may be seen of it, or nothing. Searching and reading both ask here. */
function look(space: UserSpace, asking: StoredConversation, id: string): Look | undefined {
  // As it is now: it can have been deleted, or moved to another project.
  const chat = stored(space, id);
  if (!chat || chat.incognito || chat.parentId || chat.shelf || chat.projectId !== asking.projectId) return undefined;
  const branch = shownBranch(space, id);
  if (branch.some((event) => event.private)) return undefined;
  if (id !== asking.id) return { chat, branch };
  const replaced = replacedIn(space, id);
  return replaced && { chat, branch: branch.slice(0, Math.max(0, branch.findIndex((event) => event.id === replaced.before))).filter((event) => !replaced.carried.includes(event.id)) };
}

/**
 * Whether the conversation `from` may find and read a chat. Only chats in the same project, or in none like itself. Never from an incognito chat,
 * and never one, nor what a helper did, nor a chat whose shown branch has an attachment marked private. Of the chat that asks only what a summary replaced.
 */
export function mayLook(space: UserSpace, from: StoredConversation, chat: StoredConversation): boolean {
  const asking = askingChat(space, from);
  return asking !== undefined && look(space, asking, chat.id) !== undefined;
}
/** Where the text of a chat ends for whoever asks: of the chat that asks, at what the model still has. */
export function lookUntil(space: UserSpace, from: StoredConversation, id: string): string | undefined {
  return askingChat(space, from)?.id === id ? replacedIn(space, id)?.before : undefined;
}

export const pathOf = (id: string): string => `/conversations/${id.slice(-8)}`;
/** The chat at an address that a search named. Of two that end alike, the one used last. Nothing when there is none that may be looked at. */
export function findPast(space: UserSpace, from: StoredConversation, path: string): StoredConversation | undefined {
  const [, end] = /^\/conversations\/([0-9a-z]{8})$/.exec(path) ?? [];
  if (!end) return undefined;
  return space.conversations.db.all("SELECT id FROM conversations WHERE right(id, 8) = ? ORDER BY updated_at DESC", end)
    .map((row) => space.conversations.get(String(row.id))).find((chat) => mayLook(space, from, chat));
}

/** The chat with this id, for whoever was given a link to it. Nothing when there is none that may be looked at. */
export function pickPast(space: UserSpace, from: StoredConversation, id: string): StoredConversation | undefined {
  const chat = stored(space, id);
  return chat && mayLook(space, from, chat) ? chat : undefined;
}

// A chat as text

type Line = { from: number; text: string };
/** The lines of a text, long ones broken at a space. `from`: where each begins in the text. */
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let from = 0;
  for (const line of text.split("\n")) {
    let at = 0;
    while (line.length - at > most.line) {
      const space = line.slice(at, at + most.line + 1).lastIndexOf(" ");
      let end = at + (space > 0 ? space : most.line);
      // Not between the two halves of a character.
      if (space <= 0 && /[\ud800-\udbff]/.test(line.charAt(end - 1))) end--;
      lines.push({ from: from + at, text: line.slice(at, end) });
      at = space > 0 ? end + 1 : end;
    }
    lines.push({ from: from + at, text: line.slice(at).replace(/\r$/, "") });
    from += line.length + 1;
  }
  return lines;
}
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const nameOf = (title: string): string => oneLine(title) || "Conversation";
/** The name of a side-panel item that a call made or changed. */
function shownBeside(event: ConversationEvent): string | undefined {
  if (event.kind !== "tool" || event.body.name !== "panel" || !event.body.ok) return undefined;
  const { title, read } = (event.body.detail ?? {}) as { title?: unknown; read?: unknown };
  return typeof title === "string" && read !== true ? oneLine(title) : undefined;
}

/**
 * The branch of a chat that is shown, as text: what the person and the assistant said, with attachments and side-panel items by name only.
 * `until`: only what stands before this event. `lineOf`: the line, from 1, where the text of a message begins.
 */
export function chatAsText(space: UserSpace, id: string, until?: string): { text: string; lineOf: ReadonlyMap<string, number> } {
  const { title, createdAt } = space.conversations.get(id);
  const { timeZone } = today(space);
  const clock = (at: string): string => new Date(wall(Date.parse(at), timeZone)).toISOString().slice(0, 16).replace("T", " ");
  const path = space.conversations.path(id);
  const end = until === undefined ? path.length : path.findIndex((event) => event.id === until);
  const messages: { id: string; at: string; who: string; text: string; names: string[] }[] = [];
  let beside: Set<string> | undefined;
  for (const event of path.slice(0, Math.max(0, end))) {
    if (event.kind === "user") {
      const files = event.body.attachments.map((file) => oneLine(file.name));
      messages.push({ id: event.id, at: event.at, who: "user", text: event.body.text, names: files.length ? [`Attached: ${files.join(", ")}`] : [] });
    } else if (event.kind === "assistant") {
      beside = new Set();
      messages.push({ id: event.id, at: event.at, who: "assistant", text: event.body.text, names: [] });
    } else {
      const name = shownBeside(event), last = messages.at(-1);
      if (name === undefined || !last || !beside || beside.has(name)) continue;
      beside.add(name);
      last.names.push(`Side panel: ${name}`);
    }
  }
  const said = messages.filter((message) => message.text || message.names.length);
  const started = clock(said[0]?.at ?? createdAt).slice(0, 10), used = clock(said.at(-1)?.at ?? createdAt).slice(0, 10);
  const lines = [`# ${nameOf(title)}`, `Started ${started}, last used ${used}. ${said.length} ${said.length === 1 ? "message" : "messages"}.`];
  const lineOf = new Map<string, number>();
  for (const { id: eventId, at, who, text, names } of said) {
    lines.push("", `[${clock(at)}] The ${who}:`);
    lineOf.set(eventId, lines.length + 1);
    if (text) for (const line of linesOf(text)) lines.push(line.text);
    lines.push(...names);
  }
  return { text: lines.join("\n"), lineOf };
}

// Searching

type Condition = { sql: string; values: (string | number | null)[] };
const all = (conditions: readonly Condition[]): Condition => ({ sql: conditions.map(({ sql }) => `(${sql})`).join(" AND "), values: conditions.flatMap(({ values }) => values) });

function inPeriod({ from, to }: Period, column: string): Condition[] {
  return [...(from === null ? [] : [{ sql: `${column} >= ?`, values: [from] }]), ...(to === null ? [] : [{ sql: `${column} < ?`, values: [to] }])];
}
/**
 * Whether a row of `search_texts t` may be found. Part of every query, so that no limit is used up by what may not. The chats are looked up once
 * and named in each, or the database would go through all events again for every word.
 */
function findable(space: UserSpace, asking: StoredConversation, period: Period | null): Condition {
  const replaced = replacedIn(space, asking.id);
  const chats = all([
    // Not read as JSON by the database, which refuses some characters that may stand in it. Inside a text the quotation marks would be escaped.
    { sql: `project_id IS NOT DISTINCT FROM ? AND body NOT LIKE '%"parentId":"%'`, values: [asking.projectId] },
    ...(replaced ? [] : [{ sql: "id <> ?", values: [asking.id] }]),
  ]);
  const began = period ? "(SELECT e.at FROM events e WHERE e.conversation_id = conversations.id ORDER BY e.seq LIMIT 1)" : "NULL";
  let own = space.conversations.db.all(`SELECT id, updated_at AS used, ${began} AS began FROM conversations WHERE ${chats.sql}`, ...chats.values);
  // When a chat began and was last used costs little to know, and leaves only those that can have a message in the period.
  if (period) own = own.filter(({ used, began: first }) => first !== null && (period.from === null || String(used) >= period.from) && (period.to === null || String(first) < period.to));
  const ids = own.map((row) => String(row.id));
  const conditions: Condition[] = [{ sql: "t.conversation_id = ANY(string_to_array(?, ' '))", values: [ids.join(" ")] }];
  if (replaced) {
    conditions.push({
      sql: "t.conversation_id <> ? OR (t.event_id IN (SELECT id FROM events WHERE conversation_id = ? AND seq < ?) AND t.event_id <> ALL(string_to_array(?, ' ')))",
      values: [asking.id, asking.id, replaced.seq, replaced.carried.join(" ")],
    });
  }
  if (period) {
    const said = all(inPeriod(period, "e.at"));
    // Most lie in the period as a whole. Looking up the time of each of their messages would take most of the search.
    const whole = own.filter(({ used, began: first }) => within(period, String(first)) && within(period, String(used))).map((row) => String(row.id));
    // Copies in a fork were written into the index later than they were said, so only the events know the time.
    conditions.push({
      sql: `t.conversation_id = ANY(string_to_array(?, ' ')) OR CASE WHEN t.event_id IS NULL THEN EXISTS (SELECT 1 FROM events e WHERE e.conversation_id = t.conversation_id AND e.kind IN ('user', 'assistant') AND ${said.sql})
        ELSE EXISTS (SELECT 1 FROM events e WHERE e.id = t.event_id AND ${said.sql}) END`,
      values: [whole.join(" "), ...said.values, ...said.values],
    });
  }
  return all(conditions);
}

type Term = { typed: string; term: string };
/** Words that belong to a time. Beside one they say nothing about what is looked for. */
const besideTime = new Set(["before", "after", "since", "until", "during"]);
function termsOf(query: string, period: Period | null): Term[] {
  const found = new Map<string, Term>();
  for (const typed of wordsOf(fold(query))) {
    const [term] = terms(typed);
    if (term && !found.has(term) && !(period && besideTime.has(typed))) found.set(term, { typed, term });
    if (found.size === most.terms) break;
  }
  return [...found.values()];
}
/** Whether what stands beside a time looks for nothing, as in "what was it last week". A single letter of some scripts is a word. */
const saysNothing = (rest: string): boolean => wordsOf(fold(rest)).every((word) => besideTime.has(word) || (!terms(word).length && (word.length > 1 || /[a-z0-9]/.test(word))));

/** One row that matches. */
type Hit = { chat: string; eventId: string | null; at: string; text: string; score: number };
const hitOf = (row: Row): Hit => ({ chat: String(row.conversation_id), eventId: row.event_id === null ? null : String(row.event_id), at: String(row.at), text: String(row.text), score: 0 });
/** The time comes from the event; a title has that of the last message. */
const columns = `t.id, t.conversation_id, t.event_id, left(t.text, ${most.characters}) AS text,
  coalesce(CASE WHEN t.event_id IS NULL THEN (SELECT max(at) FROM events WHERE conversation_id = t.conversation_id AND kind IN ('user', 'assistant')) ELSE (SELECT at FROM events WHERE id = t.event_id) END, t.at) AS at`;

function hitsByWords(space: UserSpace, may: Condition, wanted: readonly Term[]): Hit[] {
  const { db } = space.conversations;
  const count = (condition: Condition): number => Number(db.get(`SELECT count(*) AS count FROM (SELECT 1 FROM search_texts t WHERE ${condition.sql} LIMIT ${most.counted}) counted`, ...condition.values)?.count);
  const lookedUp = wanted.map(({ typed, term }) => {
    // The index holds words with their endings, which a short term would match far too much without.
    const words = term.length >= begins ? queryWord(term, true) : [...new Set([typed, term])].map((word) => queryWord(word)).join(" | ");
    const condition = all([{ sql: "t.words @@ ?::tsquery", values: [words] }, may]);
    return { term, condition, count: count(condition) };
  }).filter((each) => each.count > 0).sort((a, b) => a.count - b.count);
  if (!lookedUp.length) return [];
  const rows = new Map<number, Hit>();
  for (const { condition } of lookedUp) {
    if (rows.size >= most.rows) break;
    const found = db.all(`SELECT ${columns} FROM search_texts t WHERE ${condition.sql} AND t.id <> ALL(string_to_array(?, ' ')::bigint[]) ORDER BY t.id DESC LIMIT ?`, ...condition.values, [...rows.keys()].join(" "), most.rows - rows.size);
    for (const row of found) rows.set(Number(row.id), hitOf(row));
  }
  const hits = [...rows.values()];
  const scores = lexicalScores(wanted.map(({ typed }) => typed).join(" "), hits.map((hit) => hit.text), { count: count(may), frequency: new Map(lookedUp.map((each) => [each.term, each.count])) }, begins);
  return hits.flatMap((hit, index) => { const score = scores[index] ?? 0; return score > 0 ? [{ ...hit, score: hit.eventId === null ? score * titleCounts : score }] : []; });
}
/** Other scripts that put no space between words, so that every word stands inside a longer row of letters. */
const unspaced = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** For what the index cannot find, such as a part of a word, and scripts that put no space between words. A short word alone, such as "cat", is not looked for inside longer ones. */
function hitsByCharacters(space: UserSpace, may: Condition, wanted: string, written: string): Hit[] {
  const { length } = [...written], dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(written);
  if (length < (dense ? 2 : 3) || (!dense && !unspaced.test(written) && length < begins && /^[\p{L}\p{N}]+$/u.test(wanted))) return [];
  return space.conversations.db.all(`SELECT ${columns} FROM search_texts t WHERE strpos(t.folded, ?) > 0 AND ${may.sql} ORDER BY t.id DESC LIMIT ?`, wanted, ...may.values, most.rows)
    .map((row) => { const hit = hitOf(row); return { ...hit, score: hit.eventId === null ? titleCounts : 1 }; });
}

/** `at`: when the last message in the period was said, for a search by a time alone. */
type Candidate = { id: string; hits: Hit[]; score: number; at?: string };
/** The best row of a chat counts most, two more a little, and a chat of today half as much again as an old one. */
function ranked(hits: readonly Hit[], now: Date): Candidate[] {
  const chats = new Map<string, Hit[]>();
  for (const hit of hits) { const others = chats.get(hit.chat); if (others) others.push(hit); else chats.set(hit.chat, [hit]); }
  return [...chats].map(([id, own]) => {
    own.sort((a, b) => b.score - a.score || (a.at < b.at ? 1 : -1));
    const [best, second, third] = own as [Hit, Hit | undefined, Hit | undefined];
    const days = Math.max(0, (now.getTime() - Date.parse(best.at)) / day);
    return { id, hits: own, score: (best.score + 0.25 * ((second?.score ?? 0) + (third?.score ?? 0))) * (1 + 0.5 * 0.5 ** (days / 60)) };
  }).sort((a, b) => b.score - a.score);
}

const within = (period: Period | null, at: string): boolean => !period || ((period.from === null || at >= period.from) && (period.to === null || at < period.to));
/** A fork keeps the times of what it copied, so this tells a copy from the same words said twice. */
const saidOnce = (hit: Hit): string => JSON.stringify([hit.at, hit.text]);
const usedLast = <T extends { chat: StoredConversation }>(found: readonly T[]): T[] => found.toSorted((a, b) => (a.chat.updatedAt < b.chat.updatedAt ? 1 : a.chat.updatedAt > b.chat.updatedAt ? -1 : 0));

/** Of the best chats, what may be looked at and is on the branch shown; what a fork copied only once, for the chat used last. */
function lookedAt(space: UserSpace, asking: StoredConversation, hits: readonly Hit[], period: Period | null, now: Date): Candidate[] {
  const best: (Look & { own: Hit[] })[] = [];
  for (const { id, hits: own } of ranked(hits, now).slice(0, most.branches)) {
    const seen = look(space, asking, id);
    if (!seen) continue;
    const shown = new Set(seen.branch.map((event) => event.id));
    const messages = seen.branch.filter((event) => event.message);
    const titleFits = id !== asking.id && (!period || messages.some((event) => within(period, event.at)));
    const kept = own.flatMap((hit) => (hit.eventId === null ? (titleFits ? [{ ...hit, at: messages.at(-1)?.at ?? hit.at }] : []) : shown.has(hit.eventId) ? [hit] : []));
    if (kept.length) best.push({ ...seen, own: kept });
  }
  const said = new Map<string, string>(), titled: Look[] = [];
  const once: Hit[] = [];
  for (const { own, ...seen } of usedLast(best)) {
    // The chat used later that has the same messages stands for this one with its title too, which a fork only adds a word to.
    const copies = own.flatMap((hit) => (hit.eventId === null ? [] : (said.get(saidOnce(hit)) ?? [])));
    const twin = titled.some((other) => copies.includes(other.chat.id)) || (own.every((hit) => hit.eventId === null) && forkOf(space, seen, titled));
    for (const hit of own) if (hit.eventId === null ? !twin : !said.has(saidOnce(hit))) once.push(hit);
    for (const hit of own) if (hit.eventId === null) titled.push(seen); else if (!said.has(saidOnce(hit))) said.set(saidOnce(hit), seen.chat.id);
  }
  return ranked(once, now);
}
/** Whether one of these chats begins with the same message, said at the same moment. */
function forkOf(space: UserSpace, { branch }: Look, others: readonly Look[]): boolean {
  const first = others.length ? firstMessage(space, branch) : undefined;
  return first !== undefined && others.some((other) => { const theirs = firstMessage(space, other.branch); return theirs !== undefined && saidOnce(theirs) === saidOnce(first); });
}
function firstMessage(space: UserSpace, branch: readonly Shown[]): Hit | undefined {
  for (const { id, message } of branch) {
    const row = message && space.conversations.db.get(`SELECT ${columns} FROM search_texts t WHERE t.event_id = ?`, id);
    if (row) return hitOf(row);
  }
  return undefined;
}

/** For a time alone: the chats with a message in it, the newest first, each with how it begins. */
function chatsIn(space: UserSpace, asking: StoredConversation, period: Period): Candidate[] {
  const may = findable(space, asking, period);
  const rows = space.conversations.db.all(`SELECT t.conversation_id, max(e.at) AS at FROM search_texts t JOIN events e ON e.id = t.event_id WHERE ${may.sql} GROUP BY t.conversation_id ORDER BY 2 DESC LIMIT ${most.branches}`, ...may.values);
  const found = rows.flatMap((row): (Look & { first: Hit; at: string })[] => {
    const seen = look(space, asking, String(row.conversation_id));
    const at = seen?.branch.findLast((event) => event.message && within(period, event.at))?.at;
    const first = seen && at !== undefined ? firstMessage(space, seen.branch) : undefined;
    return seen && at !== undefined && first ? [{ ...seen, first, at }] : [];
  });
  const begun = new Set<string>();
  return usedLast(found).filter(({ first }) => { const known = begun.has(saidOnce(first)); begun.add(saidOnce(first)); return !known; })
    .sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, most.chatsInTime).map(({ chat, at, first }) => ({ id: chat.id, at, score: 0, hits: [first] }));
}

/** Where in a text most of the wanted words stand close together. */
function placeOf(text: string, wanted: readonly Term[], exact: string): number {
  const folded = fold(text);
  const found: { at: number; term: string }[] = [];
  for (const match of folded.matchAll(/[\p{L}\p{N}]+/gu)) {
    const [word] = match, own = terms(word)[0];
    const fits = wanted.find(({ term }) => term === own || (term.length >= begins && word.startsWith(term)));
    if (fits) found.push({ at: match.index, term: fits.term });
  }
  let best = { at: Math.max(0, exact ? folded.indexOf(exact) : 0), count: 0 };
  for (const [index, { at }] of found.entries()) {
    const near = new Set<string>();
    for (let next = index; next < found.length; next++) { const other = found[next] as { at: number; term: string }; if (other.at - at > most.passage * 0.6) break; near.add(other.term); }
    if (near.size > best.count) best = { at, count: near.size };
  }
  // Only letters with accents and the like take another number of characters when they are folded.
  return /[^\s!-~]/.test(text) ? unfoldedPlace(text, best.at) : best.at;
}
/** Half a character cannot be sent. */
const whole = (text: string): string => text.replace(/[\ud800-\udfff]/gu, "");
/** At most so many characters, on one line. */
function shortened(text: string, length: number, cut = false): string {
  const line = oneLine(text);
  return line.length > length || cut ? `${whole(line.slice(0, Math.max(0, length - 1)))}…` : whole(line);
}
/** The part of a text around a place in it, and where that part begins. */
function around(text: string, place: number, length: number): { from: number; text: string } {
  let from = Math.max(0, place - Math.floor(length / 3));
  if (from > 0) { const space = text.slice(from, place).search(/\s/); if (space >= 0) from += space; }
  while (from < place && /\s/.test(text.charAt(from))) from++;
  const cut = text.slice(from, from + length);
  return { from, text: `${from > 0 ? "…" : ""}${shortened(cut, length - (from > 0 ? 1 : 0), from + length < text.length)}` };
}

/**
 * Looks through the person's earlier chats: titles, their messages and the answers, on the branch that is shown. A time in the query, such as
 * "last week", limits what counts. When nothing from then matches, all times are searched with the whole query, and `elsewhen` says so.
 */
export function searchPast(s: Services, space: UserSpace, from: StoredConversation, query: string, now = new Date()): { chats: FoundChat[]; elsewhen: boolean } {
  const asking = from.incognito ? undefined : askingChat(space, from);
  if (!asking) return { chats: [], elsewhen: false };
  const asked = query.slice(0, most.query).trim();
  const { rest, period } = readPeriod(asked, now, today(space, now).timeZone);

  type Found = { chats: Candidate[]; wanted: Term[]; exact: string; length: number };
  const search = (text: string, when: Period | null): Found => {
    const wanted = termsOf(text, when), may = findable(space, asking, when);
    // Taking a time out can leave a comma at an end.
    const written = when ? text.replace(/^[\p{P}\s]+/u, "").replace(/[\p{P}\s]+$/u, "") : text;
    const chats = wanted.length ? lookedAt(space, asking, hitsByWords(space, may, wanted), when, now).slice(0, most.chats) : [];
    if (chats.length) return { chats, wanted, exact: "", length: most.passage };
    const exact = fold(written);
    return { chats: exact ? lookedAt(space, asking, hitsByCharacters(space, may, exact, written), when, now).slice(0, most.chats) : [], wanted: [], exact, length: most.passage };
  };
  let found: Found = period && saysNothing(rest) ? { chats: chatsIn(space, asking, period), wanted: [], exact: "", length: most.opening } : search(rest, period);
  const elsewhen = period !== null && !found.chats.length;
  if (elsewhen) found = search(asked, null);

  const { wanted, exact, length } = found;
  const chats = found.chats.map(({ id, hits, at }): FoundChat => {
    const { title, archived } = space.conversations.get(id);
    const { lineOf } = chatAsText(space, id, lookUntil(space, from, id));
    const messages = hits.filter((hit) => hit.eventId !== null).slice(0, most.passages);
    const passages = (messages.length ? messages : hits.slice(0, 1)).map((hit): Passage => {
      if (hit.eventId === null) return { eventId: null, who: "title", at: hit.at, line: 1, text: shortened(hit.text, length) };
      const part = around(hit.text, placeOf(hit.text, wanted, exact), length);
      const line = (lineOf.get(hit.eventId) ?? 1) + Math.max(0, linesOf(hit.text).findLastIndex((each) => each.from <= part.from));
      return { eventId: hit.eventId, who: space.conversations.event(id, hit.eventId).kind === "user" ? "user" : "assistant", at: hit.at, line, text: part.text };
    }).sort((a, b) => a.line - b.line);
    return { id, title, path: pathOf(id), at: at ?? (hits[0] as Hit).at, archived, foreign: holdsOutsideText(s, space, id), passages };
  });
  return { chats, elsewhen: elsewhen && chats.length > 0 };
}

// What the model is told

/** How long ago a day was, in words, both as they are written in a date. */
function age(then: string, date: string): string {
  const days = Math.round((Date.parse(date) - Date.parse(then)) / day);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 63) return `${Math.floor(days / 7)} weeks ago`;
  const [year = 0, month = 0, on = 0] = date.split("-").map(Number), [thenYear = 0, thenMonth = 0, thenOn = 0] = then.split("-").map(Number);
  const months = (year - thenYear) * 12 + month - thenMonth - (on < thenOn ? 1 : 0);
  return months < 24 ? `${months} months ago` : `${Math.floor(months / 12)} years ago`;
}
/** A passage shorter than this says too little to leave another chat out for. */
const least = 80;

/** What a search found, for the model, always within `outputCap` tokens. Chats that do not fit are left out from the end; `chats` are those it names. */
export function pastAnswer(space: UserSpace, { chats, elsewhen }: { chats: readonly FoundChat[]; elsewhen: boolean }, outputCap: number, now = new Date()): { text: string; chats: FoundChat[] } {
  if (!chats.length) return { text: "No earlier chat matches that. Try other words, or a time such as last week.", chats: [] };
  const room = Math.floor(outputCap / 0.29), { date } = today(space, now);
  const dayOf = (at: string): string => today(space, new Date(at)).date;
  const source = (chat: FoundChat, passages: readonly Passage[], length: number, name: number): string => asSource(shortened(nameOf(chat.title), name),
    passages.map(({ line, at, who, text }) => `line ${line}, ${dayOf(at)}, the ${who}: ${shortened(text, length)}`).join("\n"),
    { path: chat.path, at: `${dayOf(chat.at)}, ${age(dayOf(chat.at), date)}${chat.archived ? ", archived" : ""}` });
  const answer = (count: number, sources: readonly string[]): string => [
    `Today is ${date}. ${count === 1 ? "1 earlier chat matches. It is" : `${count} earlier chats match. They are`} old: check what may have changed.${elsewhen ? " Nothing from that time matched, so these are from other times." : ""}`,
    ...sources, "To read on, use read with that path and start.",
  ].join("\n");
  for (let count = chats.length; count > 0; count--) {
    const shown = chats.slice(0, count), last = shown.at(-1) as FoundChat;
    const before = shown.slice(0, -1).map((chat) => source(chat, chat.passages, most.passage, most.passage));
    // The last one is given what is left. The only one is cut as far as it takes.
    for (const [passages, shortest, name] of [[last.passages, least, most.passage], ...(count === 1 ? [[last.passages.slice(0, 1), 20, most.passage], [last.passages.slice(0, 1), 1, 40]] : [])] as [Passage[], number, number][]) {
      for (let length = most.passage; length >= shortest; length -= length > 20 ? 20 : 1) {
        const text = answer(count, [...before, source(last, passages, length, name)]);
        if (text.length <= room) return { text, chats: shown.map((chat, index) => (index === count - 1 ? { ...chat, passages } : chat)) };
      }
    }
  }
  const first = chats[0] as FoundChat;
  return { text: `An earlier chat matches: ${first.path}`, chats: [first] };
}
