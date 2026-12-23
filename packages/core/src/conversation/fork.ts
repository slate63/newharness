import { copyFileSync, existsSync, lstatSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join, parse } from "node:path";
import { copiedUpTo, type ConversationEvent } from "@newharness/protocol";
import { filesOf, wasRead } from "../attachments/attachments.ts";
import { UserError } from "../errors.ts";
import { renameNotes } from "../files/overview.ts";
import { folderBytes } from "../server/upkeep.ts";
import type { Database, Row } from "../storage/database.ts";
import { idInText, newId } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { copyInside } from "../workspace/copy-inside.ts";
import { hostsClosed } from "./closed-hosts.ts";
import { nextStep } from "./render.ts";
import { skillTexts } from "./skill-texts.ts";
import type { StoredConversation } from "./store.ts";
import { holdsWebText } from "./web-text.ts";

/** What a conversation keeps in its folder that its history speaks of, beside its attachments. What is temporary stays behind. */
const always = ["edits", "panel", "received", "scratch", "skills", "spill", "views", "web"];

const everywhere = <T>(value: T, change: (text: string) => string): T => {
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((each) => everywhere(each, change)) as T;
  return typeof value === "object" && value !== null ? (Object.fromEntries(Object.entries(value).map(([key, each]) => [key, everywhere(each, change)])) as T) : value;
};

/**
 * The path up to where nothing is still open: a round of tools that has not ended belongs to the original alone.
 * What the model was to be told meanwhile, such as a new permission mode, still counts.
 * So does a call that a message asks for and that has not ended: made here too, it would put a second helper on the same files.
 */
export function settledPath(path: readonly ConversationEvent[]): ConversationEvent[] {
  const open = nextStep(path).step === "tools" ? path.findLastIndex((event) => event.kind === "assistant") : path.length;
  const settled = path.filter((event, index) => index < open || event.kind === "notice");
  const answered = settled.findLastIndex((event) => event.kind === "assistant" || event.kind === "tool");
  return settled.map((event, index) => {
    if (index <= answered || event.kind !== "user" || !event.body.start) return event;
    const { start: _start, skill: _skill, ...body } = event.body;
    return { ...event, body };
  });
}

/** The path with the notice that says up to where its messages come from somebody else's chat, also when the branch left before that notice: the copy has only this branch. */
function withSharedNotice(path: ConversationEvent[], events: readonly ConversationEvent[]): ConversationEvent[] {
  const notice = events.find((event) => event.seq === copiedUpTo(events));
  let at = notice ? path.findLastIndex((event) => event.seq < notice.seq) + 1 : 0;
  if (!notice || at === 0 || path.some((event) => event.id === notice.id)) return path;
  // Nothing may stand between a call and its result.
  while (path[at]?.kind === "tool") at++;
  return path.toSpliced(at, 0, notice);
}

/**
 * The rows of the side-panel items, read again now that their files are copied. Meanwhile the person can have typed on in a newest version, which keeps its number:
 * that one file is copied again, in one go with the reading. What was added since stays behind, and what was removed goes from the copy too.
 */
function itemsNow(db: Database, items: readonly Row[], versions: readonly Row[], from: string, to: string): { items: Row[]; versions: Row[] } {
  const found = items.flatMap((old) => {
    const id = String(old.id);
    const item = db.get("SELECT * FROM panel_items WHERE id = ?", id);
    if (!item) { rmSync(join(to, id), { recursive: true, force: true }); return []; }
    const known = versions.filter((version) => version.item_id === id).map((version) => Number(version.number));
    const kept = db.all("SELECT * FROM panel_versions WHERE item_id = ? ORDER BY number", id).filter((version) => known.includes(Number(version.number)));
    const numbers = new Set(kept.map((version) => Number(version.number)));
    for (const number of known) if (!numbers.has(number)) rmSync(join(to, id, String(number)), { force: true });
    const last = String(Math.max(...known));
    if (item.updated_at !== old.updated_at && existsSync(join(from, id, last))) copyFileSync(join(from, id, last), join(to, id, last));
    return [{ item, versions: kept }];
  });
  return { items: found.map(({ item }) => item), versions: found.flatMap((each) => each.versions) };
}

/**
 * A second conversation with the same history, files and settings, which goes its own way from here. The original is only read, so it may be at work.
 * Everything gets an id of its own. Ids are long and random, so they are replaced wherever they stand, also in what a tool told the model.
 * `ensureRoom` reserves what the copy takes on the disk, or refuses.
 */
export async function forkConversation(space: UserSpace, id: string, ensureRoom: (bytes: number) => Promise<() => void>): Promise<StoredConversation> {
  const store = space.storeFor(id);
  const original = store.get(id);
  if (original.parentId) throw new UserError("invalid", "A helper's work cannot be continued on its own.");
  const events = store.events(id);
  const path = withSharedNotice(settledPath(store.path(id)), events);
  const inPath = new Set(path.map((event) => event.id));
  // The states of the files at its messages lie in the person's one store, but those of an incognito conversation in its own folder. Read before that is
  // copied, so that the copy names nothing it does not hold. Older ones, with 40 digits, stay with the original.
  const states = store.db.all("SELECT event_id, snapshot, at FROM checkpoints WHERE conversation_id = ?", id).filter((row) => inPath.has(String(row.event_id)) && String(row.snapshot).length === 64);
  const folders = original.incognito && states.length ? [...always, "snapshots"] : always;
  const files = store.attachments(id).filter((file) => path.some((event) => event.kind === "user" && event.body.attachments.some((sent) => sent.id === file.id)));
  // Those that do not come along can have been read all the same, and what was read of them does.
  const filesRead = [...new Set([...(original.filesRead ?? []), ...store.attachments(id).filter((file) => !files.some(({ id: sent }) => sent === file.id) && wasRead(events, file)).map((file) => file.name)])];
  const items = store.db.all("SELECT * FROM panel_items WHERE conversation_id = ?", id);
  const versions = store.db.all("SELECT v.* FROM panel_versions v JOIN panel_items i ON i.id = v.item_id WHERE i.conversation_id = ?", id);
  const pages = store.db.all("SELECT * FROM web_pages WHERE conversation_id = ?", id);
  const made = store.db.all("SELECT * FROM made_files WHERE conversation_id = ?", id);
  const stands = store.db.all("SELECT * FROM stands WHERE conversation_id = ?", id).filter((row) => inPath.has(String(row.event_id)));
  const ids = new Map([...inPath, ...files.map((file) => file.id), ...[...items, ...made].map((row) => String(row.id))].map((old) => [old, newId()]));
  const renamed = <T>(value: T): T => everywhere(value, (text) => text.replace(idInText, (found) => ids.get(found) ?? found));
  const fresh = (old: unknown): string => ids.get(String(old)) as string;
  const prefixes = path.flatMap((event) => (event.kind === "prefix" ? [{ id: event.id, body: JSON.stringify(renamed(store.prefix(event.id))) }] : []));
  // Only what the model still has the instructions of is in use in the copy.
  const prefix = path.findLast((event) => event.kind === "prefix");
  const inUse = new Set(prefix ? skillTexts(path, prefix.id, store.prefix(prefix.id), prefix.body.model.model).flatMap((text) => (text.closed ? [] : [text.name])) : []);
  const skills = original.skills.filter((skill) => inUse.has(skill.name));
  const retiredSkills = original.retiredSkills.filter((name) => inUse.has(name));

  // Without a message of its own yet, the person writes the first one.
  const fromJob = (original.fromJob || store.db.get("SELECT 1 AS one FROM jobs WHERE conversation_id = ?", id) !== undefined) && path.some((event) => event.kind === "user");
  const { kind, incognito, projectId, workspaceId, model, nextModel, window, effort, mode, instructions, seed, web, helper } = original;
  const title = original.title && `${original.title.slice(0, 190)} (fork)`;
  const from = space.conversationFolder(id);
  // Files that were not sent, or belong to another branch, stay behind.
  const attached = new Set(files.flatMap(filesOf));
  const sizes = await Promise.all(folders.map((name) => folderBytes(join(from, name))));
  const release = await ensureRoom([...attached].reduce((sum, name) => sum + (lstatSync(join(from, "attachments", name), { throwIfNoEntry: false })?.size ?? 0), sizes.reduce((sum, { bytes }) => sum + bytes, 0)));
  const forkId = newId();
  // It exists once it is whole. Until then its files gather elsewhere, so nobody can write to half of it or delete it.
  const to = space.unfinishedFolder(forkId, incognito);
  try {
    await copyInside(join(from, "attachments"), join(to, "attachments"), attached);
    // Commands write in scratch while it is copied. The others are only the server's to write, but are treated the same.
    for (const name of folders) await copyInside(join(from, name), join(to, name));
    renameNotes(to, ids);
    // Deleted meanwhile, and its files with it: the copy would have holes.
    if (!space.has(id)) throw new UserError("not-found", "The conversation was deleted before its copy was ready.");
    const current = itemsNow(store.db, items, versions, join(from, "panel"), join(to, "panel"));
    // What is named after something that has another id here.
    for (const folder of [join(to, "panel"), join(to, "views")]) {
      if (existsSync(folder)) for (const file of readdirSync(folder)) {
        const { name, ext } = parse(file);
        if (ids.has(name)) renameSync(join(folder, file), join(folder, `${fresh(name)}${ext}`)); else rmSync(join(folder, file), { recursive: true, force: true });
      }
    }
    const place = space.conversationFolder(forkId, incognito);
    if (existsSync(to)) renameSync(to, place);
    try {
      return space.createConversation({ kind, pinned: false, incognito, projectId, workspaceId, model, nextModel, window, effort, mode, instructions, seed, title, web, helper, ...(holdsWebText(space, id) ? { webText: true } : {}), ...(fromJob ? { fromJob } : {}), ...(filesRead.length ? { filesRead } : {}), ...(hostsClosed(space, original) ? { hostsClosed: true } : {}) }, forkId, (copy) => {
        for (const file of files) copy.saveAttachment(forkId, { ...file, id: fresh(file.id) });
        let parent: string | null = null;
        for (const [seq, event] of path.entries()) {
          copy.putCopy({ ...event, id: fresh(event.id), conversationId: forkId, seq, parentId: parent, body: renamed(event.body) } as ConversationEvent);
          parent = fresh(event.id);
        }
        for (const { id: old, body } of prefixes) copy.db.run("INSERT INTO prefixes VALUES (?, ?)", fresh(old), body);
        for (const row of stands) copy.db.run("INSERT INTO stands VALUES (?, ?, ?, ?)", fresh(row.event_id), forkId, row.place as string, row.move as string);
        for (const row of states) copy.db.run("INSERT INTO checkpoints (event_id, conversation_id, snapshot, at) VALUES (?, ?, ?, ?)", fresh(row.event_id), forkId, row.snapshot as string, row.at as string);
        for (const row of current.items) {
          copy.db.run("INSERT INTO panel_items (id, conversation_id, type, title, language, updated_at, outside, copied, web_text, data_open) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            fresh(row.id), forkId, row.type as string, row.title as string, row.language as string, row.updated_at as string, row.outside as number, row.copied as number, row.web_text as number, row.data_open as number);
          const [data, text] = ["panel_data", "panel_texts"].map((table) => store.db.get(`SELECT * FROM ${table} WHERE item_id = ?`, String(row.id)));
          if (data) copy.db.run("INSERT INTO panel_data (item_id, body, revision, updated_at) VALUES (?, ?, ?, ?)", fresh(row.id), data.body as string, data.revision as number, data.updated_at as string);
          if (text) copy.db.run("INSERT INTO panel_texts (item_id, start, folded, words, at) VALUES (?, ?, ?, ?::tsvector, ?)", fresh(row.id), text.start as string, text.folded as string, text.words as string, text.at as string);
        }
        for (const row of current.versions) copy.db.run("INSERT INTO panel_versions (item_id, number, at, made_by, hash, seen) VALUES (?, ?, ?, ?, ?, ?)", fresh(row.item_id), row.number as number, row.at as string, row.made_by as string, row.hash as string, row.seen as number);
        for (const row of pages) {
          copy.db.run("INSERT INTO web_pages (conversation_id, number, address, final_address, origin, state, title, snippet, date, problem, characters, hash, links, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            forkId, row.number as number, row.address as string, row.final_address as string, row.origin as string, row.state as string, row.title as string, row.snippet as string, row.date as string | null, row.problem as string, row.characters as number, row.hash as string, row.links as string, row.at as string);
        }
        for (const row of made) {
          copy.db.run("INSERT INTO made_files (id, conversation_id, event_id, place, path, media_type, bytes, picture, made_at, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            fresh(row.id), forkId, ids.get(String(row.event_id)) ?? null, row.place as string, row.path as string, row.media_type as string, row.bytes as number, row.picture as string | null, row.made_at as string, row.changed_at as string);
        }
        // What is copied was, or will be, looked at for memories in the original.
        if (path.length) copy.db.run("INSERT INTO memory_reviews VALUES (?, ?)", forkId, path.length - 1);
        copy.setHead(forkId, parent);
        // With the title, so that it is found by it.
        copy.update(forkId, { title, skills, retiredSkills, refusedPictures: original.refusedPictures.flatMap((old) => ids.get(old) ?? []) });
      });
    } catch (error) { rmSync(place, { recursive: true, force: true }); throw error; }
  } finally {
    rmSync(to, { recursive: true, force: true });
    release();
  }
}
