import { join } from "node:path";
import type { OwnHelper, ReasoningEffort } from "@newharness/protocol";
import { Agreements } from "../agreements/agreements.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import { looksSecret, notesTooLong } from "../memory/memories.ts";
import { readable, withoutHidden } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { namesInside } from "../workspace/files.ts";
import { readInside } from "../workspace/local.ts";
import { type HelperFile, mostBytes, parseHelper, tooLarge } from "./file.ts";
import type { NotesFrom, OwnCopy } from "./kinds.ts";

/** Where somebody works. What is left out counts as none. */
export type HelperPlace = { projectId?: string | null | undefined; workspaceId?: string | null | undefined; incognito?: boolean };
/** A file of a helper that lies elsewhere. `bytes` are missing when it could not be read, and `problem` says why. */
export type FoundFile = { placeId: string; file: string; bytes?: Uint8Array; problem?: string };
/**
 * Helpers that the person did not write. Each is off until they agree to exactly its content. Asked again at every use, so it reads what is there now,
 * and it gives only what this person may see. `prefix` goes before each name, such as that of a plugin.
 */
export type HelperSource = { source: "workspace" | "plugin" | "everyone"; list: (space: UserSpace, place: HelperPlace) => FoundFile[]; prefix?: (space: UserSpace, placeId: string) => string };
/** What a helper starts with. The model and the effort are as the file names them, and are chosen when it starts. */
export type FoundHelper = OwnCopy & { name: string; description: string; pinned: boolean; model: string; effort: ReasoningEffort | null };

/** The kind of agreement to a helper the person did not write. Its subject is the place, a slash and the name. */
const agreedHelper = "helper";
export const mostInPlace = 50;
const mostAtOnce = 20;
/** Files whose reading is remembered. A file made to be slow takes a tenth of a second, and it is asked for again and again. */
const mostRemembered = 300;
const order = ["workspace", "plugin", "everyone"] as const;

/** `raw` is what the person set, whether or not it counts now. */
type Entry = { shown: OwnHelper; file: HelperFile | undefined; text: string; raw: { enabled: boolean; notesFrom: string; /** The person added it from an offer. */ taken: boolean } };

/** Emoji are put together with characters that show nothing by themselves. */
const emoji = /\p{RGI_Emoji}/gv;
export const holdsHidden = (text: string): boolean => { const plain = text.replace(/^\uFEFF/, "").replace(emoji, ""); return withoutHidden(plain) !== plain; };

function textOf({ bytes, problem }: FoundFile): string {
  if (!bytes) throw new UserError("refused", problem ?? "This file cannot be read.");
  if (bytes.length > mostBytes) throw tooLarge();
  // Strict and with every sign, so that two files never give the same text.
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new UserError("invalid", "This file is not plain text."); }
}
/** Runs it, and gives the words for the person when it is refused. */
function attempt<T>(work: () => T): { value: T; problem: "" } | { value: undefined; problem: string } {
  try { return { value: work(), problem: "" }; } catch (error) { if (error instanceof UserError) return { value: undefined, problem: error.message }; throw error; }
}

type Parsed = { value: HelperFile; problem: "" } | { value: undefined; problem: string };

const noRight = (error: unknown): boolean => ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");

/** The files directly in `.agents/agents/` of a workspace that the person trusts. */
function inWorkspace({ workspaceManager: manager }: Pick<Services, "workspaceManager">): HelperSource {
  return {
    source: "workspace",
    list(space, { workspaceId: placeId }) {
      if (!placeId || !manager.has(space, placeId) || !manager.trusted(space, placeId)) return [];
      // An offered folder can be away, or not be offered to this person any more.
      const { value: root } = attempt(() => manager.folder(space, placeId));
      if (root === undefined) return [];
      const folder = join(root, ".agents", "agents");
      let names: string[];
      try { names = namesInside(root, folder).filter((name) => name.endsWith(".md")); } catch (error) { if (noRight(error)) return []; throw error; }
      const found: FoundFile[] = [];
      for (const [index, file] of names.entries()) {
        if (found.length === mostInPlace) {
          const more = names.length - index - 1;
          found.push({ placeId, file, problem: `Only the first ${mostInPlace} helpers of a folder are read. This one${more ? ` and ${more} more are` : " is"} left out.` });
          break;
        }
        try {
          // One byte more shows that it is too large.
          const bytes = readInside(root, join(folder, file), mostBytes + 1);
          if (bytes) found.push({ placeId, file, bytes });
        } catch (error) {
          if (!noRight(error)) throw error;
          found.push({ placeId, file, problem: "The server has no right to read this file." });
        }
      }
      return found;
    },
  };
}

/** The helpers that a person wrote, and what they set for those that lie elsewhere. */
export class OwnHelpers {
  readonly #s: Pick<Services, "projects" | "workspaceManager" | "memories">;
  /** A feature adds one for what it brings. */
  readonly sources: HelperSource[];
  /** The hash of what is offered to a person now under this id. Undefined when it is not. */
  offered: (space: UserSpace, offerId: string) => string | undefined = () => undefined;
  /** By who wrote it and the hash of its text, the one used last at the end. */
  readonly #parsed = new Map<string, Parsed>();
  constructor(services: Pick<Services, "projects" | "workspaceManager" | "memories">) {
    this.#s = services;
    this.sources = [inWorkspace(services)];
  }

  #parse(text: string, source: OwnHelper["source"], hash: string): Parsed {
    const key = `${source}:${hash}`;
    const parsed = this.#parsed.get(key) ?? attempt(() => parseHelper(text, source));
    this.#parsed.delete(key);
    this.#parsed.set(key, parsed);
    if (this.#parsed.size > mostRemembered) this.#parsed.delete(this.#parsed.keys().next().value as string);
    return parsed;
  }
  #row(space: UserSpace, id: string): Row | undefined { return space.db.get("SELECT * FROM helpers WHERE id = ?", id); }
  #entry(row: Row | undefined, now: { id: string; source: OwnHelper["source"]; placeId: string | null; name: string; hash: string; text: string; file: HelperFile | undefined; problem: string; agreed: boolean; warnings?: string[] }): Entry {
    const { id, source, placeId, name, hash, text, file, problem, agreed, warnings = [] } = now;
    const raw = { enabled: row?.enabled === 1, notesFrom: String(row?.notes_from ?? ""), taken: typeof row?.offer_id === "string" };
    return {
      file, text, raw,
      shown: {
        id, version: Number(row?.version ?? 1), name, description: file?.description ?? "", source, placeId, enabled: raw.enabled && agreed && !problem, pinned: row?.pinned === 1, shadowedBy: null,
        tools: file?.tools ?? [], writes: file?.writes ?? false, model: file?.model ?? "inherit", effort: file?.effort ?? null, steps: file?.steps ?? 0, mode: file?.mode ?? null, skills: file?.skills ?? [], servers: file?.servers ?? [],
        keepsNotes: file?.keepsNotes ?? false, notes: String(row?.notes ?? ""), hash, changed: raw.enabled && !agreed, tokens: file ? estimateTokens(file.instructions) : 0,
        unused: file?.unused ?? [], problem, warnings: [...(file?.warnings ?? []), ...warnings], offer: null,
      },
    };
  }
  /** One that the person wrote. */
  #written(space: UserSpace, row: Row): Entry {
    const source = row.source as "user" | "project";
    const text = String(row.text);
    const { value: file, problem } = this.#parse(text, source, String(row.hash));
    const entry = this.#entry(row, { id: String(row.id), source, placeId: row.place_id === null ? null : String(row.place_id), name: String(row.name), hash: String(row.hash), text, file, problem, agreed: true });
    const offeredNow = typeof row.offer_id === "string" ? this.offered(space, row.offer_id) : undefined;
    if (offeredNow !== undefined) entry.shown.offer = { id: String(row.offer_id), newer: offeredNow !== row.offer_hash };
    return entry;
  }
  #ofPlace(space: UserSpace, projectId: string | null): Entry[] {
    return space.db.all("SELECT * FROM helpers WHERE source = ? AND coalesce(place_id, '') = ? AND text IS NOT NULL", projectId ? "project" : "user", projectId ?? "")
      .map((row) => this.#written(space, row)).sort((a, b) => (a.shown.name < b.shown.name ? -1 : 1));
  }
  #strange(space: UserSpace, place: HelperPlace, { source, list, prefix }: HelperSource): Entry[] {
    const agreements = new Agreements(space.db);
    const first = new Map<string, string>();
    return list(space, place).map((found) => {
      const { placeId } = found;
      const read = attempt(() => textOf(found));
      const text = read.value ?? "";
      const hash = sha256(found.bytes ?? "");
      const parsed = read.value === undefined ? read : this.#parse(text, source, hash);
      const name = parsed.value?.name;
      const taken = name === undefined ? undefined : first.get(`${placeId}/${name}`);
      if (name !== undefined && taken === undefined) first.set(`${placeId}/${name}`, found.file);
      const usable = name !== undefined && taken === undefined;
      // A name holds no "!", so an unusable file never stands for a helper.
      const id = usable ? `${placeId}:${name}` : `${placeId}:!${sha256(found.file).slice(0, 32)}`;
      return this.#entry(usable ? this.#row(space, id) : undefined, {
        id, source, placeId, name: `${prefix?.(space, placeId) ?? ""}${name ?? readable(found.file.replace(/\.md$/, "")).slice(0, 80)}`, hash, text, file: parsed.value,
        problem: parsed.problem || (taken === undefined ? "" : `${readable(taken)} has this name already.`), agreed: usable && agreements.agreed(agreedHelper, `${placeId}/${name}`, hash),
        warnings: holdsHidden(text) ? ["This file holds characters that cannot be seen. Look at it closely before you switch it on."] : [],
      });
    });
  }
  /** Those that go before others with the same name come first. */
  #all(space: UserSpace, place: HelperPlace): Entry[] {
    const strange = this.sources.toSorted((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
    const entries = [...(place.projectId ? this.#ofPlace(space, place.projectId) : []), ...this.#ofPlace(space, null), ...strange.flatMap((source) => this.#strange(space, place, source))];
    const used = new Map<string, string>();
    for (const { shown } of entries) {
      shown.shadowedBy = used.get(shown.name) ?? null;
      if (shown.enabled && !shown.shadowedBy) used.set(shown.name, shown.source);
    }
    return entries;
  }
  #get(space: UserSpace, id: string): Entry {
    const row = this.#row(space, id);
    if (row && row.text !== null) return this.#written(space, row);
    const [placeId, rest] = id.split(":");
    const entry = placeId && rest ? this.sources.flatMap((source) => this.#strange(space, { workspaceId: placeId }, source)).find(({ shown }) => shown.id === id) : undefined;
    if (!entry) throw notFound("helper");
    return entry;
  }

  /** Reads the files of this place one by one, with others served in between. After it, `list`, `usable` and `find` hold nobody up. */
  async prepare(space: UserSpace, place: HelperPlace): Promise<void> {
    const written = space.db.all("SELECT source, hash, text FROM helpers WHERE text IS NOT NULL AND coalesce(place_id, '') IN ('', ?)", place.projectId ?? "").map((row) => ({ source: row.source as OwnHelper["source"], hash: String(row.hash), text: String(row.text) }));
    const strange = this.sources.flatMap(({ source, list }) => list(space, place).flatMap((found) => {
      const { value: text } = attempt(() => textOf(found));
      return text === undefined ? [] : [{ source, hash: sha256(found.bytes ?? ""), text }];
    }));
    for (const { source, hash, text } of [...written, ...strange]) {
      if (this.#parsed.has(`${source}:${hash}`)) continue;
      this.#parse(text, source, hash);
      await new Promise((resolve) => { setImmediate(resolve); });
    }
  }
  /** All that this place has, also those that are off or cannot be used. */
  list(space: UserSpace, place: HelperPlace): OwnHelper[] {
    if (place.projectId) this.#s.projects.get(space, place.projectId);
    if (place.workspaceId) this.#s.workspaceManager.name(space, place.workspaceId);
    return this.#all(space, place).map(({ shown }) => shown);
  }
  /** Those switched on in a conversation, at most 20 and pinned ones first. Each is a copy, because what was read is remembered. Where memory is off, they have no notes and take none. */
  usable(space: UserSpace, conversation: HelperPlace): FoundHelper[] {
    const remembers = this.#s.memories.enabled(space, conversation.projectId ?? null, conversation.incognito ?? false);
    return this.#all(space, conversation).filter(({ shown }) => shown.enabled && !shown.shadowedBy).sort((a, b) => Number(b.shown.pinned) - Number(a.shown.pinned)).slice(0, mostAtOnce)
      .flatMap(({ shown, file, raw }) => (file ? [structuredClone({
        id: shown.id, name: shown.name, description: file.description, pinned: shown.pinned, hash: shown.hash, brief: file.instructions, tools: file.tools, writes: file.writes, mode: file.mode, skills: file.skills, servers: file.servers, maxTurns: file.steps,
        notes: remembers ? shown.notes : "", ...(remembers && raw.notesFrom ? { notesFrom: raw.notesFrom as NotesFrom } : {}), keepsNotes: remembers && file.keepsNotes, outside: raw.taken || (shown.source !== "user" && shown.source !== "project"), model: file.model, effort: file.effort,
      })] : []));
  }
  find(space: UserSpace, conversation: HelperPlace, name: string): FoundHelper | undefined { return this.usable(space, conversation).find((each) => each.name === name); }
  read(space: UserSpace, id: string): { text: string; hash: string } {
    const { shown, text } = this.#get(space, id);
    return { text, hash: shown.hash };
  }

  save(space: UserSpace, { id: given, projectId, text }: { id?: string | undefined; projectId?: string | null | undefined; text: string }): OwnHelper {
    const before = given === undefined ? undefined : this.#get(space, given).shown;
    if (before && before.source !== "user" && before.source !== "project") throw new UserError("refused", "You did not write this helper, so it cannot be changed here.");
    const placeId = projectId === undefined ? (before?.placeId ?? null) : projectId;
    if (placeId) this.#s.projects.get(space, placeId);
    const source = placeId ? "project" : "user";
    const { name } = parseHelper(text, source);
    const others = this.#ofPlace(space, placeId).filter(({ shown }) => shown.id !== before?.id);
    if (others.some(({ shown }) => shown.name === name)) throw new UserError("conflict", `There is a helper named ${name} already.`);
    if (others.length >= mostInPlace) throw new UserError("refused", `There are ${mostInPlace} helpers already. Delete one first.`);
    const id = before?.id ?? newId();
    if (before) space.db.run("UPDATE helpers SET version = version + 1, hash = ?, updated_at = ?, source = ?, place_id = ?, name = ?, text = ? WHERE id = ?", sha256(text), now(), source, placeId, name, text, id);
    else space.db.run("INSERT INTO helpers (id, version, hash, updated_at, created_at, source, place_id, name, enabled, pinned, text) VALUES (?, 1, ?, ?, ?, ?, ?, ?, 1, 0, ?)", id, sha256(text), now(), now(), source, placeId, name, text);
    return this.#get(space, id).shown;
  }
  /** What is offered of a helper that the person has: its file, without its notes. */
  offerable(space: UserSpace, id: string): { name: string; description: string; hash: string; text: string } {
    const { shown, text } = this.#get(space, id);
    if (shown.source !== "user" && shown.source !== "project") throw new UserError("refused", "You did not write this helper, so you cannot offer it.");
    if (shown.problem) throw new UserError("refused", shown.problem);
    return { name: shown.name, description: shown.description, hash: shown.hash, text };
  }
  /** The person's copy of an offer. */
  copyOf(space: UserSpace, offerId: string): { id: string; text: string } | undefined {
    const row = space.db.get("SELECT id, text FROM helpers WHERE offer_id = ? AND text IS NOT NULL LIMIT 1", offerId);
    return row && { id: String(row.id), text: String(row.text) };
  }
  /** Adds a copy of what is offered, or puts it in place of the copy that is there, which keeps its notes and stays where it is. */
  takeOffer(space: UserSpace, offer: { id: string; hash: string }, text: string): void {
    space.db.transaction(() => {
      const { id } = this.save(space, { id: this.copyOf(space, offer.id)?.id, text });
      space.db.run("UPDATE helpers SET offer_id = ?, offer_hash = ? WHERE id = ?", offer.id, offer.hash, id);
    });
  }
  update(space: UserSpace, { id, ...change }: { id: string; enabled?: boolean | undefined; hash?: string | undefined; pinned?: boolean | undefined; notes?: string | undefined }): OwnHelper {
    const { shown, file, raw } = this.#get(space, id);
    if (!file || shown.problem) throw new UserError("refused", shown.problem);
    const enabled = change.enabled ?? raw.enabled;
    const pinned = change.pinned ?? shown.pinned;
    const notes = change.notes ?? shown.notes;
    if (notes !== shown.notes) {
      if (looksSecret(notes)) throw new UserError("refused", "That looks like a password, key or account number, so it is not kept.");
      if (notesTooLong(notes)) throw new UserError("refused", `The notes of ${shown.name} are full. Shorten them first.`);
    }
    const strange = shown.source !== "user" && shown.source !== "project";
    if (strange && change.enabled && change.hash !== shown.hash) throw new UserError("conflict", "This helper changed. Look at it again.");
    space.db.transaction(() => {
      if (strange && change.enabled !== undefined) {
        const [agreements, subject] = [new Agreements(space.db), `${shown.placeId}/${file.name}`];
        // The hash is that of what was read just now, and the same as the person was shown.
        if (change.enabled) agreements.agree(agreedHelper, subject, shown.hash); else agreements.forget(agreedHelper, subject);
      }
      space.db.run(
        `INSERT INTO helpers (id, version, hash, updated_at, created_at, source, place_id, name, enabled, pinned, notes) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET version = helpers.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, enabled = excluded.enabled, pinned = excluded.pinned, notes = excluded.notes,
         notes_from = CASE WHEN excluded.notes !~ '\\S' THEN '' ELSE helpers.notes_from END`,
        id, shown.hash, now(), now(), shown.source, shown.placeId, shown.name, enabled ? 1 : 0, pinned ? 1 : 0, notes);
    });
    return this.#get(space, id).shown;
  }
  delete(space: UserSpace, id: string): void {
    const { shown } = this.#get(space, id);
    if (shown.source !== "user" && shown.source !== "project") throw new UserError("refused", "You did not write this helper, so it cannot be deleted here. You can switch it off.");
    space.db.run("DELETE FROM helpers WHERE id = ?", id);
  }
  /** The helpers of a place that are switched on, with what was agreed to. */
  switchedOn(space: UserSpace, placeId: string): { id: string; hash: string }[] {
    return this.sources.flatMap((source) => this.#strange(space, { workspaceId: placeId }, source)).filter(({ shown }) => shown.placeId === placeId && shown.enabled).map(({ shown }) => ({ id: shown.id, hash: shown.hash }));
  }
  /** Agrees again to what the person had agreed to, for a place that is as it was then. */
  restore(space: UserSpace, before: readonly { id: string; hash: string }[]): void {
    for (const { id, hash } of before) {
      const now = this.sources.flatMap((source) => this.#strange(space, { workspaceId: id.split(":")[0] }, source)).find(({ shown }) => shown.id === id)?.shown;
      if (now && !now.problem && now.hash === hash) this.update(space, { id, enabled: true, hash });
    }
  }
  /** For a project or a workspace that is gone: its helpers, their notes and what was agreed to. Says whether there was anything. */
  removePlace(space: UserSpace, placeId: string): boolean {
    const had = space.db.get("SELECT 1 AS one FROM helpers WHERE place_id = ? LIMIT 1", placeId) !== undefined;
    space.db.transaction(() => {
      space.db.run("DELETE FROM helpers WHERE place_id = ?", placeId);
      new Agreements(space.db).forgetBelow(agreedHelper, `${placeId}/`);
    });
    return had;
  }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, OwnHelpers>();
export function provideHelpers({ spaces }: Pick<Services, "spaces">, own: OwnHelpers): void { known.set(spaces, own); }
/** The helpers that people of this server described. */
export function helpersOf({ spaces }: Pick<Services, "spaces">): OwnHelpers {
  const own = known.get(spaces);
  if (!own) throw new Error("This server keeps no helpers of people.");
  return own;
}
