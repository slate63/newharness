/**
 * Measures how long a search in earlier chats takes: 100,000 made-up messages in 2,000 chats, 200 searches. Everybody waits while one runs, so 95 of
 * 100 should take less than 300 ms. A maintainer runs it by hand: `node scripts/past-chats-speed.ts`. By itself it uses the PostgreSQL that the tests
 * use, inside this process. For a real one give the folder of its socket and a user, with the password in PGPASSWORD if it wants one:
 * `node scripts/past-chats-speed.ts /var/run/postgresql postgres`. That one needs an empty database named `newharness_speed`, and nothing else is touched.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchPast } from "../packages/core/src/chats/past.ts";
import type { Services } from "../packages/core/src/server/services.ts";
import { type Database, Store } from "../packages/core/src/storage/database.ts";
import { newId } from "../packages/core/src/storage/ids.ts";
import { fold, wordSet, wordsOf } from "../packages/core/src/storage/words.ts";
import { UserSpaces } from "../packages/core/src/users/space.ts";

const chats = 2000, messages = 50, searches = 200;
const [socket, user = "postgres"] = process.argv.slice(2);

/** The same numbers each time, so that two runs can be compared. */
let state = 20_261_222;
const random = (): number => { state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0; return state / 2 ** 32; };
const syllables = "ba be bi bo da de di do fa fe ga go ka ke ki ko la le li lo ma me mi mo na ne ni no pa pe ra re ri ro sa se si so ta te ti to va ve wa we".split(" ");
const vocabulary = Array.from({ length: 20_000 }, () => Array.from({ length: 2 + Math.floor(random() * 3) }, () => syllables[Math.floor(random() * syllables.length)]).join(""));
/** Few words stand in many messages and most in few, as in a language. */
const word = (): string => vocabulary[Math.floor(vocabulary.length * random() ** 3)] as string;
const words = (count: number): string => Array.from({ length: count }, word).join(" ");

function insert(db: Database, table: string, columns: string, select: string, rows: readonly object[]): void {
  for (let at = 0; at < rows.length; at += 2000) db.run(`INSERT INTO ${table} (${columns}) SELECT ${select} FROM json_array_elements(?::json) r`, JSON.stringify(rows.slice(at, at + 2000)));
}
function fill(db: Database, now: number): string {
  const talks: object[] = [], events: object[] = [], texts: object[] = [];
  const shown = (id: string, eventId: string | null, at: string, text: string) => { const folded = fold(text); return { c: id, e: eventId, at, t: text, f: folded, w: wordSet(wordsOf(folded)) }; };
  let asking = "";
  for (let chat = 0; chat < chats; chat++) {
    const id = newId(), title = words(3), began = now - Math.floor(random() * 700 * 86_400_000);
    let parent: string | null = null, at = "";
    for (let seq = 0; seq < messages; seq++) {
      const eventId = newId(), person = seq % 2 === 0, text = words(person ? 5 + Math.floor(random() * 30) : 40 + Math.floor(random() * 200));
      at = new Date(began + seq * 60_000).toISOString();
      events.push({ i: eventId, c: id, s: seq, p: parent, k: person ? "user" : "assistant", at, b: JSON.stringify(person ? { text, attachments: [] } : { text, reasoning: "", toolCalls: [], model: "none", finish: "stop" }) });
      texts.push(shown(id, eventId, at, text));
      parent = eventId;
    }
    texts.push(shown(id, null, at, title));
    talks.push({ i: id, at, t: title, h: parent, b: JSON.stringify({ kind: "chat", pinned: false, incognito: false, workspaceId: null, instructions: "" }) });
    asking = id;
  }
  insert(db, "conversations", "id, version, hash, updated_at, created_at, title, head, body", "r->>'i', 1, '', r->>'at', r->>'at', r->>'t', r->>'h', r->>'b'", talks);
  insert(db, "events", "id, conversation_id, seq, parent_id, kind, at, body", "r->>'i', r->>'c', (r->>'s')::int, r->>'p', r->>'k', r->>'at', r->>'b'", events);
  insert(db, "search_texts", "conversation_id, event_id, at, text, folded, words", "r->>'c', r->>'e', r->>'at', r->>'t', r->>'f', array_to_tsvector(string_to_array(r->>'w', ' '))", texts);
  // A running server does this by itself now and then.
  for (const table of ["conversations", "events", "search_texts"]) db.run(`ANALYZE ${table}`);
  return asking;
}

const folder = mkdtempSync(join(tmpdir(), "nh-speed-"));
const store = new Store(socket ? { kind: "server", external: false, socket, name: "newharness_speed", user, password: process.env.PGPASSWORD ?? "", tls: null } : { kind: "embedded", folder: null, prefix: "speed_" });
const person = newId();
const spaces = new UserSpaces(folder, store);
try {
  const now = new Date(), space = spaces.get(person);
  let from = performance.now();
  const asking = space.conversations.get(fill(space.db, now.getTime()));
  console.log(`Filled with ${chats * messages} messages in ${chats} chats in ${Math.round((performance.now() - from) / 1000)} s.`);
  // Nothing outside the chats themselves: no projects, MCP servers or skills.
  const services = { connectors: { alwaysLoaded: () => [] }, outsideText: () => false } as unknown as Services;
  const times = ["", "", "", " last month", " 2026", " last week"];
  const took = Array.from({ length: searches }, (_, index) => {
    // Now and then only a time, and now and then something that is nowhere, which takes a look at every text.
    const query = index % 20 === 19 ? "last month" : index % 20 === 9 ? `xyzzy${index}` : words(1 + (index % 6)) + (times[index % times.length] ?? "");
    from = performance.now();
    const { chats: found } = searchPast(services, space, asking, query, now);
    return { ms: performance.now() - from, query, found: found.length };
  }).sort((a, b) => a.ms - b.ms);
  const at = (part: number) => Math.round(took[Math.min(took.length - 1, Math.floor(took.length * part))]?.ms ?? 0);
  console.log(`${searches} searches: middle ${at(0.5)} ms, 95th percentile ${at(0.95)} ms, longest ${at(1)} ms (${took.at(-1)?.query}). ${took.filter((each) => each.found).length} found something.`);
} finally {
  spaces.close();
  store.removeUser(person);
  store.close();
  rmSync(folder, { recursive: true, force: true });
}
process.exit(0);
