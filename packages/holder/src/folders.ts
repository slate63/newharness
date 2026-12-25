import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { type MountPlace, overlaps, pathsOverlap, placeOf, placesBelow } from "@newharness/core/folders/mounts";
import type { HeldFolder } from "@newharness/protocol/holder";
import { z } from "zod";
import type { OwnFolder } from "./folder-rules.ts";

/** How the ids of a runner's folders begin, so that one that is gone is never taken for the copy of a workspace. */
export const mountedIds = "folder-";
/** What the protocol lets a computer say of its folders. */
const mostFolders = 20;
const longestName = 60;
const Ids = z.record(z.string(), z.string().startsWith(mountedIds).max(64));

/** Hidden folders and those that a NAS makes for itself are left out, and so are names that cannot be shown as they are. */
const canBeNamed = (name: string): boolean => name.isWellFormed() && !/^[.@#]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);
const may = (path: string, right: number): boolean => { try { accessSync(path, right); return true; } catch { return false; } };
/** A folder, and no link to one: that could lead anywhere in the container. */
const isFolder = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

/** Whether a folder is, holds or lies in something of the runner's own. The same folder of the machine can be mounted twice, so the places on the disk are compared too. */
function ownCheck(own: readonly string[]): (path: string) => boolean {
  let mountinfo = "";
  try { mountinfo = readFileSync("/proc/self/mountinfo", "utf8"); } catch { /* Only Linux has it. */ }
  const places = (path: string): MountPlace[] => { const place = placeOf(path, mountinfo); return [...(place ? [place] : []), ...placesBelow(path, mountinfo)]; };
  const ownPlaces = own.flatMap(places);
  return (path) => own.some((each) => pathsOverlap(path, each)) || places(path).some((place) => ownPlaces.some((each) => overlaps(place, each)));
}

/** What the server is told of one. The mode of the conversation decides what is asked, because nobody sits at a runner. */
const heldOf = (id: string, name: string, writable: boolean): HeldFolder => ({
  id, name: name.slice(0, longestName).toWellFormed(), paused: false, mode: writable ? "auto-run" : "plan", trusted: false, answersFromWeb: true, undo: true,
  // Commands here get no host, see record 0058. Git is not looked at.
  commands: { engine: "sandbox", reason: "", background: true, network: false }, git: null, place: "", move: "", instructionFiles: [],
});

/** The folders that whoever runs this computer mounted directly below one place, such as `/folders`. Each is known by its name, and keeps its id while it is away. */
export class MountedFolders {
  readonly #root: string;
  readonly #file: string;
  readonly #own: readonly string[];
  readonly #log: (line: string) => void;
  #folders: readonly OwnFolder[] = [];
  #said = "";
  /** `file` keeps the ids. `own` are the places of the runner itself, which are never offered. */
  constructor({ root, file, own, log }: { root: string; file: string; own: readonly string[]; log: (line: string) => void }) { this.#root = root; this.#file = file; this.#own = own; this.#log = log; }

  /** As they were at the last look. */
  list(): readonly OwnFolder[] { return this.#folders; }

  /** Looks what is there now. True when something is different. */
  look(): boolean {
    const notes: string[] = [];
    let found: readonly OwnFolder[];
    // Without its ids no folder is offered: another id would be another workspace for the server.
    try { found = this.#find(notes); } catch (error) { found = []; notes.push(`No folder is offered, because ${this.#file} cannot be used: ${(error as Error).message}`); }
    if (found.length) notes.unshift(`Folders offered to whoever added this runner: ${found.map(({ held }) => (held.mode === "plan" ? `${held.name} (only for reading)` : held.name)).join(", ")}.`);
    const said = notes.join("\n");
    if (said !== this.#said) for (const note of notes.length ? notes : ["No folder is offered any more."]) this.#log(note);
    this.#said = said;
    const isNew = JSON.stringify(found) !== JSON.stringify(this.#folders);
    this.#folders = found;
    return isNew;
  }

  #find(notes: string[]): OwnFolder[] {
    let root: string, names: string[];
    try { root = realpathSync.native(this.#root); names = readdirSync(root).filter((name) => canBeNamed(name) && isFolder(join(root, name))).sort(); } catch { return []; }
    if (!names.length) return [];
    const isOwn = ownCheck(this.#own);
    const usable = names.filter((name) => {
      const path = join(root, name);
      const why = isOwn(path) ? "it holds the runner's own data, or lies in it" : may(path, constants.R_OK | constants.X_OK) ? "" : `user ${process.getuid?.()}:${process.getgid?.()} may not read it`;
      if (why) notes.push(`The folder ${name} is not offered: ${why}.`);
      return !why;
    });
    const ids = this.#ids();
    // One that is known already never makes room for a new one.
    const offered = [...usable.filter((name) => ids.has(name)), ...usable.filter((name) => !ids.has(name))].slice(0, mostFolders);
    if (usable.length > mostFolders) notes.push(`Only ${mostFolders} folders are offered. Left out: ${usable.filter((name) => !offered.includes(name)).slice(0, 10).join(", ")}.`);
    const added = offered.filter((name) => !ids.has(name));
    for (const name of added) ids.set(name, `${mountedIds}${randomUUID()}`);
    if (added.length) this.#save(ids);
    return offered.sort().map((name) => ({ host: join(root, name), held: heldOf(ids.get(name) as string, name, may(join(root, name), constants.W_OK)) }));
  }
  #ids(): Map<string, string> {
    let text: string;
    try { text = readFileSync(this.#file, "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw error;
    }
    return new Map(Object.entries(Ids.parse(JSON.parse(text))));
  }
  /** Written beside its place first, so that a sudden end leaves the one before or the new one. */
  #save(ids: ReadonlyMap<string, string>): void {
    // At the first start nothing was kept yet.
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const making = `${this.#file}.new`;
    const opened = openSync(making, "w", 0o600);
    try { writeSync(opened, JSON.stringify(Object.fromEntries(ids))); fsyncSync(opened); } finally { closeSync(opened); }
    renameSync(making, this.#file);
  }
}
