import { constants, existsSync, readdirSync, renameSync } from "node:fs";
import { cp, lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ConversationEvent } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { idInText, newId } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { nextStep } from "./render.ts";
import type { StoredConversation } from "./store.ts";

/** What a conversation keeps in its folder that its history speaks of. Snapshots stay behind, and what is temporary. */
const folders = ["attachments", "panel", "scratch", "skills", "spill"];

const everywhere = <T>(value: T, change: (text: string) => string): T => {
  if (typeof value === "string") return change(value) as T;
  if (Array.isArray(value)) return value.map((each) => everywhere(each, change)) as T;
  return typeof value === "object" && value !== null ? (Object.fromEntries(Object.entries(value).map(([key, each]) => [key, everywhere(each, change)])) as T) : value;
};

/** The path up to where nothing is still open: a round of tools that has not ended belongs to the original alone. */
export function settledPath(path: readonly ConversationEvent[]): ConversationEvent[] {
  if (nextStep(path).step !== "tools") return [...path];
  return path.slice(0, path.findLastIndex((event) => event.kind === "assistant"));
}

/**
 * A second conversation with the same history, files and settings, which goes its own way from here. The original is only read, so it may be at work.
 * Everything gets an id of its own. Ids are long and random, so they are replaced wherever they stand, also in what a tool told the model.
 */
export async function forkConversation(space: UserSpace, id: string): Promise<StoredConversation> {
  const store = space.storeFor(id);
  const original = store.get(id);
  if (original.parentId) throw new UserError("invalid", "A helper's work cannot be continued on its own.");
  const path = settledPath(store.path(id));
  const inPath = new Set(path.map((event) => event.id));
  const files = store.attachments(id).filter((file) => path.some((event) => event.kind === "user" && event.body.attachments.some((sent) => sent.id === file.id)));
  const items = store.db.all("SELECT * FROM panel_items WHERE conversation_id = ?", id);
  const versions = store.db.all("SELECT v.* FROM panel_versions v JOIN panel_items i ON i.id = v.item_id WHERE i.conversation_id = ?", id);
  const stands = store.db.all("SELECT * FROM stands WHERE conversation_id = ?", id).filter((row) => inPath.has(String(row.event_id)));
  const ids = new Map([...inPath, ...files.map((file) => file.id), ...items.map((row) => String(row.id))].map((old) => [old, newId()]));
  const renamed = <T>(value: T): T => everywhere(value, (text) => text.replace(idInText, (found) => ids.get(found) ?? found));
  const fresh = (old: unknown): string => ids.get(String(old)) as string;
  const prefixes = path.flatMap((event) => (event.kind === "prefix" ? [{ id: event.id, body: JSON.stringify(renamed(store.prefix(event.id))) }] : []));

  const { kind, incognito, projectId, workspaceId, model, window, effort, mode, instructions, seed, skills, retiredSkills } = original;
  const fork = space.createConversation({ kind, pinned: false, incognito, projectId, workspaceId, model, window, effort, mode, instructions, seed, title: original.title && `${original.title.slice(0, 190)} (fork)` });
  try {
    const from = space.conversationFolder(id);
    const to = space.conversationFolder(fork.id);
    for (const name of folders) {
      if (!existsSync(join(from, name))) continue;
      // A command may have left links, which are copied as they are, and things that are not files, which are not.
      await cp(join(from, name), join(to, name), {
        recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
        filter: async (path) => { const found = await lstat(path).catch(() => undefined); return found !== undefined && (found.isFile() || found.isDirectory() || found.isSymbolicLink()); },
      });
    }
    const panel = join(to, "panel");
    if (existsSync(panel)) for (const name of readdirSync(panel)) if (ids.has(name)) renameSync(join(panel, name), join(panel, fresh(name))); else await rm(join(panel, name), { recursive: true, force: true });

    const copy = space.storeFor(fork.id);
    copy.db.transaction(() => {
      for (const file of files) copy.saveAttachment(fork.id, { ...file, id: fresh(file.id) });
      let parent: string | null = null;
      for (const [seq, event] of path.entries()) {
        copy.putCopy({ ...event, id: fresh(event.id), conversationId: fork.id, seq, parentId: parent, body: renamed(event.body) } as ConversationEvent);
        parent = fresh(event.id);
      }
      for (const { id: old, body } of prefixes) copy.db.run("INSERT INTO prefixes VALUES (?, ?)", fresh(old), body);
      for (const row of stands) copy.db.run("INSERT INTO stands VALUES (?, ?, ?, ?)", fresh(row.event_id), fork.id, row.place as string, row.move as string);
      for (const row of items) copy.db.run("INSERT INTO panel_items VALUES (?, ?, ?, ?, ?, ?)", fresh(row.id), fork.id, row.type as string, row.title as string, row.language as string, row.updated_at as string);
      for (const row of versions) copy.db.run("INSERT INTO panel_versions VALUES (?, ?, ?, ?, ?)", fresh(row.item_id), row.number as number, row.at as string, row.made_by as string, row.hash as string);
      // What is copied was, or will be, looked at for memories in the original.
      if (path.length) copy.db.run("INSERT INTO memory_reviews VALUES (?, ?)", fork.id, path.length - 1);
      copy.setHead(fork.id, parent);
      copy.update(fork.id, { skills, retiredSkills });
    });
    return copy.get(fork.id);
  } catch (error) { space.deleteConversation(fork.id); throw error; }
}
