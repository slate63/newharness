import { rmSync } from "node:fs";
import { mkdir, open, type FileHandle, rm } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import type { ConversationEvent, MadeFile, Picture } from "@newharness/protocol";
import { openBelow, passOver, walk } from "../archive/walk.ts";
import { quoteTag } from "../conversation/source.ts";
import { notFound, UserError } from "../errors.ts";
import { mediaType } from "../knowledge/extract.ts";
import { rootOf } from "../online/root.ts";
import { headBytes, pictureIn, pictureOf } from "../pictures/header.ts";
import { viewPath } from "../pictures/view-path.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { sizeInside } from "../workspace/local.ts";
import { cleanName, fittingName, numbered } from "./names.ts";

type Place = MadeFile["place"];
type Found = { path: string; bytes: number; modified: Date; picture?: Picture | undefined };
type Known = Map<string, Row>;
/** As a row holds it. The smaller copy is of this very content, so it is forgotten together with it when the file changes. `given`: the model was given the file as it is. `from`: ids of the MCP servers that gave it. */
type Noted = Partial<Picture> & { view?: Picture; given?: true; from?: string[] };
const notedIn = ({ picture }: Row): Noted => (picture === null ? {} : (JSON.parse(String(picture)) as Noted));
export type Kept = { name: string; bytes: Buffer; /** Null while the step's event is not written yet, which is usual for a tool. */ eventId: string | null; place: "tool"; /** The id of the MCP server that gave it. */ from?: string };

const largestKept = 100 * 1024 * 1024;
const mostListed = 500;
/** One look at a chat's folder ends after this. The rest waits for the next one. */
const lookEntries = 5000;
const lookMs = 500;
/** So many conversations are remembered that are in the middle of a round, and so many with files that only a list found. The others begin again. */
const roundsKept = 100;

/** Where the model finds the files of a place, and the folder of the conversation that holds them. An agent's workspace lies elsewhere. */
const inside: Record<Place, string> = { chat: "/workspace", workspace: "/workspace", tool: "/received" };
const folders = { chat: "scratch", tool: "received" };

const passedByName = (path: string): boolean => { const name = posix.basename(path); return name.startsWith(".") || name === "node_modules" || name === "__pycache__"; };
/** A command can give a file a time that no date can say. */
const timeOf = (date: Date): string => (Number.isNaN(date.getTime()) ? new Date(0) : date).toISOString();

const isNew = (known: Known, { path, bytes, modified }: Found): boolean => { const row = known.get(path); return !row || Number(row.bytes) !== bytes || row.changed_at !== timeOf(modified); };

/** A name for the app's own sentences to the model: on one line, short, and nothing in it passes for the app's words. */
export function modelName(name: string): string {
  const plain = name.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\[/g, "(").replace(/\]/g, ")");
  return quoteTag([...plain].slice(0, 120).join(""), "notice");
}

/** The part of a row that says what the picture is. */
function pictureNoted(row: Row): Picture | null {
  const { view: _view, given: _given, from: _from, ...picture } = notedIn(row);
  return picture.mediaType === undefined ? null : (picture as Picture);
}

/** What is known of a file as a picture, without a look at the disk. `root`: the conversation that has it. `path` is where a file that a tool gave lies, `view` the smaller copy that the model is shown in its place. */
export type KeptPicture = { id: string; root: string; name: string; path: string; bytes: number; picture: Picture | null; view?: { path: string; picture: Picture } | undefined; given: boolean; /** The MCP servers that gave it. */ from: readonly string[] };
export function keptPicture(space: UserSpace, conversationId: string, id: string): KeptPicture | undefined {
  const root = rootOf(space, conversationId);
  const row = space.storeFor(root).db.get("SELECT * FROM made_files WHERE id = ? AND conversation_id = ?", id, root);
  if (!row) return undefined;
  const { view, given = false, from = [] } = notedIn(row);
  const path = String(row.path);
  return {
    id, root, name: basename(path), path: join(space.conversationFolder(root), folders.tool, path), bytes: Number(row.bytes), picture: pictureNoted(row), given, from,
    view: view && { path: viewPath(space, root, id, view), picture: view },
  };
}

/**
 * The files that steps of a conversation made and that tools handed over. A helper's are those of the conversation it works for.
 * Those of an incognito conversation are listed only in its own store.
 */
export class MadeFiles {
  #services: Pick<Services, "disk" | "bus" | "workspaces" | "workspaceManager"> | undefined;
  /** The last work for each conversation: what looks at its files and what adds to them goes one after the other. */
  readonly #turns = new Map<string, Promise<unknown>>();
  /** Files and whole folders that were seen in a round that has not ended. */
  readonly #rounds = new Map<string, Set<string>>();
  /** Files that a request for the list found first. The next look gives them too, or the step that made them would not name them. */
  readonly #listed = new Map<string, Set<string>>();

  connect(services: Pick<Services, "disk" | "bus" | "workspaces" | "workspaceManager">): void { this.#services = services; }
  get #connected() { if (!this.#services) throw new Error("The store of files is not connected."); return this.#services; }

  /** Stores a file that a tool gives, where the model reads it at `/received`. It never replaces another: an equal one of the same name is used again. */
  async keep(space: UserSpace, conversationId: string, { name, bytes, eventId, place, from }: Kept): Promise<MadeFile> {
    if (bytes.length > largestKept) throw new UserError("invalid", "That file is larger than 100 MB, so it was not kept.");
    const root = rootOf(space, conversationId);
    const own = space.conversationFolder(root);
    return this.#inTurn(root, async () => {
      const release = await this.#connected.disk.ensureRoom(space.id, bytes.length);
      try {
        // Looked up again after every wait, because the conversation may be deleted meanwhile.
        space.storeFor(root);
        const folder = join(own, folders[place]);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const path = await writeNew(folder, fittingName(cleanName(name)), bytes);
        const { db } = space.storeFor(root);
        const known = db.get("SELECT * FROM made_files WHERE conversation_id = ? AND place = ? AND path = ?", root, place, path);
        const row = known
          ?? this.#save(space, root, place, [{ path, bytes: bytes.length, modified: sizeInside(folder, join(folder, path))?.modified ?? new Date(), picture: pictureOf(bytes) }])[0] as Row;
        const { from: earlier = [], mediaType: isPicture } = notedIn(row);
        // The same picture can come from several, and each of them can be switched off. A copy under another name comes from where the first did.
        const givers = isPicture ? [...new Set([...earlier, ...(from === undefined ? await this.#giversOf(space, root, folder, bytes) : [from])])] : [];
        if (givers.length > earlier.length) this.#noteMore(space, root, String(row.id), { from: givers });
        if (!known) this.#tell(space, root);
        // A helper's event is in another store, or goes with the helper.
        if (eventId === null || root !== conversationId) return this.#shown(space, row);
        db.run("UPDATE made_files SET event_id = ? WHERE id = ?", eventId, row.id as string);
        return this.#shown(space, { ...row, event_id: eventId });
      } catch (error) {
        if (!space.has(root)) await rm(own, { recursive: true, force: true });
        throw error;
      } finally { release(); }
    });
  }

  /** The MCP servers that gave this very picture to the conversation, under whatever name. */
  async #giversOf(space: UserSpace, root: string, folder: string, bytes: Buffer): Promise<string[]> {
    const rows = space.storeFor(root).db.all(`SELECT * FROM made_files WHERE conversation_id = ? AND place = 'tool' AND bytes = ? AND picture LIKE '%"from":%'`, root, bytes.length);
    const givers: string[] = [];
    for (const row of rows) if (await holds(folder, String(row.path), bytes)) givers.push(...(notedIn(row).from ?? []));
    return givers;
  }

  /** Compares the chat's folder with what is known of it, and answers what is new or changed. In agent work there is nothing to look at. */
  async look(space: UserSpace, conversationId: string): Promise<MadeFile[]> {
    const changed = await this.#look(space, conversationId, true);
    if (changed.length) this.#tell(space, rootOf(space, conversationId));
    return changed;
  }
  async #look(space: UserSpace, conversationId: string, forStep: boolean): Promise<MadeFile[]> {
    const root = rootOf(space, conversationId);
    if (space.conversation(root).kind !== "chat") return [];
    const folder = join(space.conversationFolder(root), folders.chat);
    return this.#inTurn(root, async () => {
      const known = (): Known => new Map(space.storeFor(root).db.all("SELECT path, bytes, changed_at FROM made_files WHERE conversation_id = ? AND place = 'chat'", root).map((row) => [String(row.path), row]));
      const found = await this.#walked(root, folder, known());
      // Asked again, because a step can have noted one meanwhile.
      const latest = known();
      const changed = found.filter((file) => isNew(latest, file));
      const files = this.#save(space, root, "chat", changed).map((row) => this.#shown(space, row, true));
      const listed = this.#listed.get(root) ?? new Set<string>();
      if (!forStep) {
        for (const { id } of files) listed.add(id);
        if (listed.size) this.#listed.set(root, listed);
        for (const oldest of this.#listed.keys()) if (this.#listed.size > roundsKept) this.#listed.delete(oldest);
        return files;
      }
      this.#listed.delete(root);
      for (const { id } of files) listed.delete(id);
      if (!listed.size) return files;
      const rows = space.storeFor(root).db.all("SELECT * FROM made_files WHERE conversation_id = ? AND id IN (SELECT json_array_elements_text(?::json))", root, JSON.stringify([...listed]));
      return [...files, ...rows.map((row) => this.#shown(space, row)).filter((file) => !file.gone)];
    });
  }
  /** The files of one look. Commands may be changing the folder. */
  async #walked(root: string, folder: string, known: Known): Promise<Found[]> {
    const seen = this.#rounds.get(root) ?? new Set<string>();
    const found: Found[] = [];
    /** The folders the walk is in. */
    const above: string[] = [];
    const signal = AbortSignal.timeout(lookMs);
    let entries = 0;
    let ended = true;
    try {
      for await (const entry of walk(folder, { signal, skip: (path, kind) => kind === "link" || kind === "other" || passedByName(path) || seen.has(path) })) {
        const path = entry.path.toString();
        for (let last = above.at(-1); last !== undefined && !path.startsWith(`${last}/`); last = above.at(-1)) { seen.add(last); above.pop(); }
        if (entry.kind === "folder" && !entry.problem) above.push(path); else seen.add(path);
        // A name that is no text could not be found again by the text it is kept as.
        if (entry.file && entry.bytes > 0 && Buffer.from(path).equals(entry.path)) {
          const file: Found = { path, bytes: entry.bytes, modified: entry.modified };
          found.push(isNew(known, file) ? { ...file, picture: (await pictureIn(entry.file, entry.bytes)).picture } : file);
        }
        if (++entries >= lookEntries) { ended = false; break; }
      }
    } catch (error) {
      if (signal.aborted) ended = false;
      // Nothing was made yet, or a command closed the folder.
      else passOver(error as NodeJS.ErrnoException);
    }
    this.#rounds.delete(root);
    // One that got no further begins again, or no change would ever be seen.
    if (!ended && entries > 0) this.#rounds.set(root, seen);
    for (const oldest of this.#rounds.keys()) if (this.#rounds.size > roundsKept) this.#rounds.delete(oldest);
    return found;
  }

  /** Notes a file that `write` created. `path` is as the workspace resolved it, or relative to the workspace, and must be in it. */
  note(space: UserSpace, conversationId: string, path: string): MadeFile {
    const root = rootOf(space, conversationId);
    const place = space.conversation(root).kind === "chat" ? "chat" : "workspace";
    // Half a character pair is written to the disk as the sign for an unknown one, and the database takes only that.
    const relative = posix.relative(inside[place], posix.resolve(inside[place], path.toWellFormed()));
    if (!relative || relative === ".." || relative.startsWith("../")) throw new UserError("invalid", `${path} is not in the workspace.`);
    const { bytes, modified, start } = this.#onDisk(space, root, place, relative, headBytes) ?? { bytes: 0, modified: new Date(), start: new Uint8Array() };
    const [row] = this.#save(space, root, place, [{ path: relative, bytes, modified, picture: pictureOf(start) }]);
    this.#tell(space, root);
    return this.#shown(space, row as Row);
  }

  /**
   * The newest files, after a look at what is there now. That look tells no page: whoever is told asks for the list, and a file that a command
   * keeps writing to would never let that end. `bytes` is what those take that are still there.
   */
  async list(space: UserSpace, conversationId: string): Promise<{ files: MadeFile[]; bytes: number; more: boolean }> {
    await this.#look(space, conversationId, false);
    const root = rootOf(space, conversationId);
    const rows = space.storeFor(root).db.all(`SELECT * FROM made_files WHERE conversation_id = ? ORDER BY changed_at DESC, id DESC LIMIT ${mostListed + 1}`, root);
    const files = rows.slice(0, mostListed).map((row) => this.#shown(space, row));
    return { files, bytes: files.reduce((sum, file) => sum + (file.gone ? 0 : file.bytes), 0), more: rows.length > mostListed };
  }
  get(space: UserSpace, conversationId: string, id: string): MadeFile { return this.#shown(space, this.#row(space, conversationId, id)); }
  /** Notes that there is a smaller copy of the file. */
  noteView(space: UserSpace, conversationId: string, id: string, view: Picture): MadeFile { return this.#noteMore(space, conversationId, id, { view }); }
  /** Notes that the model is given the file as it is. From then on no smaller copy can take its place. */
  noteGiven(space: UserSpace, conversationId: string, id: string): MadeFile { return this.#noteMore(space, conversationId, id, { given: true }); }
  #noteMore(space: UserSpace, conversationId: string, id: string, more: Noted): MadeFile {
    const row = this.#row(space, conversationId, id);
    space.storeFor(String(row.conversation_id)).db.run("UPDATE made_files SET picture = ? WHERE id = ?", JSON.stringify({ ...notedIn(row), ...more } satisfies Noted), id);
    return this.get(space, conversationId, id);
  }
  /** Opened without following a link; undefined when it is gone. The caller closes it. */
  async open(space: UserSpace, conversationId: string, id: string): Promise<{ file: FileHandle; bytes: number } | undefined> {
    const row = this.#row(space, conversationId, id);
    const folder = this.#folder(space, String(row.conversation_id), row.place as Place);
    const file = folder === undefined ? undefined : await openBelow(folder, String(row.path));
    return file && { file, bytes: (await file.stat()).size };
  }

  /** Writes the step into the rows of the files its result names. A helper's steps go with the helper, and its files are rows of the conversation it works for, so they name none. */
  recorded(space: UserSpace, conversationId: string, event: ConversationEvent): void {
    if (event.kind !== "tool") return;
    const { made } = (event.body.detail ?? {}) as { made?: unknown };
    const ids = Array.isArray(made) ? made.filter((id) => typeof id === "string") : [];
    if (!ids.length) return;
    space.storeFor(conversationId).db.run("UPDATE made_files SET event_id = ? WHERE conversation_id = ? AND id IN (SELECT json_array_elements_text(?::json))", event.id, conversationId, JSON.stringify(ids));
    this.#tell(space, conversationId);
  }

  /** Tells the pages that have the conversation open. */
  #tell(space: UserSpace, root: string): void { this.#connected.bus.toOpen(space.id, root, { type: "files.changed", conversationId: root }); }

  async #inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(root) ?? Promise.resolve()).then(work, work);
    this.#turns.set(root, turn);
    try { return await turn; } finally { if (this.#turns.get(root) === turn) this.#turns.delete(root); }
  }
  #row(space: UserSpace, conversationId: string, id: string): Row {
    const root = rootOf(space, conversationId);
    const row = space.storeFor(root).db.get("SELECT * FROM made_files WHERE id = ? AND conversation_id = ?", id, root);
    if (!row) throw notFound("file");
    return row;
  }
  /** All in one statement, because there can be thousands. What is known already keeps its id, and loses the smaller copy of what it held before. */
  #save(space: UserSpace, root: string, place: Place, files: Found[]): Row[] {
    if (!files.length) return [];
    const rows = files.map(({ path, bytes, modified, picture }) => ({ id: newId(), path, media_type: mediaType(path), bytes, picture: picture ? JSON.stringify(picture) : null, changed_at: timeOf(modified) }));
    const { db } = space.storeFor(root);
    const before = db.all(`SELECT id, picture FROM made_files WHERE conversation_id = ? AND place = ? AND picture LIKE '%"view":%' AND path IN (SELECT json_array_elements_text(?::json))`, root, place, JSON.stringify(files.map(({ path }) => path)));
    const saved = db.all(
      `INSERT INTO made_files (id, conversation_id, event_id, place, path, media_type, bytes, picture, made_at, changed_at)
       SELECT f.id, ?::text, NULL, ?::text, f.path, f.media_type, f.bytes, f.picture, ?::text, f.changed_at FROM json_to_recordset(?::json) AS f(id TEXT, path TEXT, media_type TEXT, bytes BIGINT, picture TEXT, changed_at TEXT)
       ON CONFLICT (conversation_id, place, path) DO UPDATE SET media_type = excluded.media_type, bytes = excluded.bytes, picture = excluded.picture, changed_at = excluded.changed_at RETURNING *`,
      root, place, now(), JSON.stringify(rows));
    for (const row of before) { const { view } = notedIn(row); if (view) rmSync(viewPath(space, root, String(row.id), view), { force: true }); }
    return saved;
  }
  #folder(space: UserSpace, root: string, place: Place): string | undefined {
    if (place !== "workspace") return join(space.conversationFolder(root), folders[place]);
    // The workspace can be deleted while the conversation stays.
    try { return this.#connected.workspaces.agentFolder(space, space.conversation(root)); } catch (error) { if (error instanceof UserError) return undefined; throw error; }
  }
  #onDisk(space: UserSpace, root: string, place: Place, path: string, most = 0): ReturnType<typeof sizeInside> {
    return this.#inFolder(this.#folder(space, root, place), path, most);
  }
  #inFolder(folder: string | undefined, path: string, most = 0): ReturnType<typeof sizeInside> {
    if (folder === undefined) return undefined;
    try { return sizeInside(folder, join(folder, path), most); } catch (error) { return passOver(error as NodeJS.ErrnoException); }
  }
  /** Those of these rows whose files are still there, for a list over many conversations. The folder of each is looked up once. */
  present(space: UserSpace, rows: readonly Row[]): MadeFile[] {
    const known = new Map<string, string | undefined>();
    return rows.flatMap((row) => {
      const [root, place] = [String(row.conversation_id), row.place as Place];
      const key = `${place} ${root}`;
      if (!known.has(key)) known.set(key, this.#folder(space, root, place));
      const there = this.#inFolder(known.get(key), String(row.path));
      return there ? [{ ...this.#shown(space, row, true), bytes: there.bytes }] : [];
    });
  }
  /** `present`: it was just looked at, so the disk is not asked again. */
  #shown(space: UserSpace, row: Row, present = false): MadeFile {
    const place = row.place as Place;
    const path = String(row.path);
    const there = present ? { bytes: Number(row.bytes) } : this.#onDisk(space, String(row.conversation_id), place, path);
    return {
      id: String(row.id), conversationId: String(row.conversation_id), eventId: row.event_id === null ? null : String(row.event_id), place, name: basename(path), path: `${inside[place]}/${path}`,
      mediaType: String(row.media_type), bytes: there?.bytes ?? Number(row.bytes), picture: pictureNoted(row), changedAt: String(row.changed_at), gone: there === undefined,
    };
  }
}

/** Writes a file under this name or, where another file has it, a numbered one. Answers the name. Only the server writes in this folder. */
async function writeNew(folder: string, name: string, bytes: Buffer): Promise<string> {
  for (let copy = 1; ; copy++) {
    const file = numbered(name, copy);
    const target = await open(join(folder, file), "wx").catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; return undefined; });
    if (!target) {
      if (await holds(folder, file, bytes)) return file;
      continue;
    }
    try { await target.writeFile(bytes); } catch (error) { await rm(join(folder, file), { force: true }); throw error; } finally { await target.close(); }
    return file;
  }
}
async function holds(folder: string, name: string, bytes: Buffer): Promise<boolean> {
  const file = await openBelow(folder, name);
  if (!file) return false;
  try { return (await file.stat()).size === bytes.length && (await file.readFile()).equals(bytes); } finally { await file.close(); }
}
