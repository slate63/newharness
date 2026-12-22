import { randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, lstatSync, opendirSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { OfferedFolder, Params, Result } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { type MountPlace, overlaps, pathsOverlap, placeOf, placesBelow } from "./mounts.ts";

/** `host` is the folder's path as the server sees it, `writable` the right the administrator gave. */
export type OfferedPlace = { name: string; host: string; writable: boolean };
type State = OfferedFolder["state"];
type Entry = { name: string; writable: boolean; people: string[]; version: number };

const mostListed = 50;
/** What a NAS makes for itself begins with one of these signs. Names nobody can read or tell apart are left out too. */
const canBeOffered = (name: string): boolean => name.length <= 100 && !/^[.@#]|\/|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);

function problemOf(state: State): string {
  switch (state) {
    case "ready": return "";
    case "gone": return "The folder is not there. Is it still mounted?";
    case "no-read": return `The server may not read this folder. Give user ${process.getuid?.()}:${process.getgid?.()} the right to it on the machine.`;
    case "no-write": return "The server may not write here. Check the folder's rights.";
    case "own": return "This folder holds the server's own data, or lies in it. Mount another one.";
  }
}
const refusal = (state: State): UserError => new UserError(state === "gone" ? "unavailable" : "refused", problemOf(state));

const may = (path: string, right: number): boolean => { try { accessSync(path, right); return true; } catch { return false; } };
/** A folder, and not a link to one. */
const isFolder = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };
function isEmpty(path: string): boolean {
  try {
    const folder = opendirSync(path);
    try { return folder.readSync() === null; } finally { folder.closeSync(); }
  } catch { return false; }
}
/** The path without links, also of something that is not there yet. */
function real(path: string): string {
  try { return realpathSync.native(path); } catch { return dirname(path) === path ? path : join(real(dirname(path)), basename(path)); }
}
/** Trying is the only sure test: on network storage the rights shown are not always the ones that count. */
function canWrite(path: string): boolean {
  let folder: number | undefined;
  try {
    folder = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    // By the opened folder, so that a link put in its place meanwhile leads nowhere.
    const probe = join(process.platform === "linux" ? `/proc/self/fd/${folder}` : path, `.newharness-${randomBytes(8).toString("hex")}`);
    writeFileSync(probe, "", { flag: "wx" });
    unlinkSync(probe);
    return true;
  } catch { return false; } finally { if (folder !== undefined) closeSync(folder); }
}
const readMounts = (): string | undefined => { try { return readFileSync("/proc/self/mountinfo", "utf8"); } catch { return undefined; } };

/** Folders of the server's own machine, mounted below one place, and the people each is offered to. Nothing here removes or changes what is in them. */
export class OfferedFolders {
  readonly #db: Database;
  readonly #root: string;
  readonly #ownPlaces: readonly string[];
  readonly #mountinfo: () => string | undefined;
  constructor(options: { db: Database; root: string; ownPlaces: readonly string[]; mountinfo?: () => string | undefined }) {
    this.#db = options.db;
    this.#root = options.root;
    this.#ownPlaces = options.ownPlaces;
    this.#mountinfo = options.mountinfo ?? readMounts;
  }

  /** What can be offered, for administrators. What is offered stands in it also when it is not there. */
  list(): Omit<Result<"folders.list">, "place"> {
    const there = this.#names();
    const entries = new Map(this.#entries().map((entry) => [entry.name, entry]));
    const others = there.filter((name) => !entries.has(name));
    const room = Math.max(0, mostListed - entries.size);
    const shown = [...entries.keys(), ...others.slice(0, room)].sort((a, b) => a.localeCompare(b));
    const isOwn = this.#ownCheck();
    return { found: there.length > 0, more: others.length > room, folders: shown.map((name) => this.#describe(name, entries.get(name), isOwn)) };
  }

  /** Offers a folder to exactly these people. Without any it is offered no more. */
  save({ name, writable, people: given }: Params<"folders.save">): OfferedFolder {
    const people = [...new Set(given)];
    const before = this.#entry(name);
    const isOwn = this.#ownCheck();
    if (!people.length) {
      this.#db.run("DELETE FROM offered_folders WHERE name = ?", name);
      return this.#describe(name, undefined, isOwn);
    }
    const state = this.#state(name, false, isOwn);
    if (state === "own") throw refusal(state);
    // Taking people off the list always works, also while the disk is away.
    const onlyLess = before !== undefined && people.length < before.people.length && people.every((id) => before.people.includes(id)) && (before.writable || !writable);
    if (!onlyLess) {
      // By the names that are there, because some disks take a name in other letters for the same.
      if (!this.#names().includes(name)) throw refusal("gone");
      if (state !== "ready") throw refusal(state);
      if (writable && !canWrite(this.#host(name))) throw refusal("no-write");
    }
    this.#write({ name, writable, people, version: (before?.version ?? 0) + 1 });
    return this.#describe(name, this.#entry(name), isOwn);
  }

  /**
   * The folder for one person, checked anew at every call: that they are on the list, that the folder is there and is no link, and that it can be
   * read. Whoever is not on the list learns no more than of a folder that does not exist.
   */
  place(userId: string, name: string): OfferedPlace {
    const entry = this.#entry(name);
    if (!entry?.people.includes(userId)) throw notFound("folder");
    // Without the check for the server's own data, which is made at every save and every start.
    const state = this.#state(name, false, () => false);
    if (state !== "ready") throw refusal(state);
    return { name, host: this.#host(name), writable: entry.writable };
  }
  /** What a person may use, and what is wrong with it now. */
  mine(userId: string): (OfferedPlace & { problem: string })[] {
    const entries = this.#entries().filter(({ people }) => people.includes(userId));
    if (!entries.length) return [];
    const isOwn = this.#ownCheck();
    return entries.map(({ name, writable }) => ({ name, host: this.#host(name), writable, problem: problemOf(this.#state(name, writable, isOwn)) }));
  }
  people(name: string): string[] { return this.#entry(name)?.people ?? []; }

  /** Takes a person off every list. Says whether they were on any. */
  removePerson(userId: string): boolean {
    const theirs = this.#entries().filter(({ people }) => people.includes(userId));
    this.#db.transaction(() => {
      for (const entry of theirs) {
        const people = entry.people.filter((id) => id !== userId);
        if (people.length) this.#write({ ...entry, people, version: entry.version + 1 });
        else this.#db.run("DELETE FROM offered_folders WHERE name = ?", entry.name);
      }
    });
    return theirs.length > 0;
  }
  /** Stops offering what holds the server's own data or lies in it, and names it. The mounts can be others than when it was saved. */
  stopOwn(): string[] {
    const entries = this.#entries();
    if (!entries.length) return [];
    const isOwn = this.#ownCheck();
    const names = entries.filter(({ name, writable }) => this.#state(name, writable, isOwn) === "own").map(({ name }) => name);
    for (const name of names) this.#db.run("DELETE FROM offered_folders WHERE name = ?", name);
    return names;
  }

  #host(name: string): string { return join(this.#root, name); }
  /** What can be offered of what is there now, by name. */
  #names(): string[] {
    try { return readdirSync(this.#root).filter((name) => canBeOffered(name) && isFolder(this.#host(name))).sort((a, b) => a.localeCompare(b)); } catch { return []; }
  }
  #read(row: ReturnType<Database["all"]>[number]): Entry {
    return { name: String(row.name), writable: Number(row.writable) === 1, people: JSON.parse(String(row.people)) as string[], version: Number(row.version) };
  }
  #entries(): Entry[] { return this.#db.all("SELECT * FROM offered_folders ORDER BY name").map((row) => this.#read(row)); }
  #entry(name: string): Entry | undefined {
    const row = this.#db.get("SELECT * FROM offered_folders WHERE name = ?", name);
    return row && this.#read(row);
  }
  #write({ name, writable, people, version }: Entry): void {
    this.#db.run(
      `INSERT INTO offered_folders (name, writable, people, version, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET writable = excluded.writable, people = excluded.people, version = excluded.version, updated_at = excluded.updated_at`,
      name, writable ? 1 : 0, JSON.stringify(people), version, new Date().toISOString(),
    );
  }
  #describe(name: string, entry: Entry | undefined, isOwn: (name: string) => boolean): OfferedFolder {
    const writable = entry?.writable ?? false;
    const state = this.#state(name, writable, isOwn);
    return { name, state, problem: problemOf(state), writable, people: entry?.people ?? [], empty: (state === "ready" || state === "no-write") && isEmpty(this.#host(name)), version: entry?.version ?? 0 };
  }
  /** Only looks. */
  #state(name: string, writable: boolean, isOwn: (name: string) => boolean): State {
    const host = this.#host(name);
    if (!canBeOffered(name) || !isFolder(host)) return "gone";
    if (isOwn(name)) return "own";
    if (!may(host, constants.R_OK | constants.X_OK)) return "no-read";
    return writable && !may(host, constants.W_OK) ? "no-write" : "ready";
  }
  /**
   * Tells whether a folder is, holds or lies in something of the server's own. Names inside the container cannot tell it alone: the same folder of
   * the machine can be mounted twice. So the places on the disk are compared, with those of everything mounted further down on either side.
   * Where the system does not tell them, as on macOS, only the real paths are.
   */
  #ownCheck(): (name: string) => boolean {
    const mountinfo = this.#mountinfo() ?? "";
    const places = (path: string): MountPlace[] => { const place = placeOf(path, mountinfo); return [...(place ? [place] : []), ...placesBelow(path, mountinfo)]; };
    // A link and what it leads to are both the server's.
    const own = [...new Set(this.#ownPlaces.flatMap((path) => [path, real(path)]))];
    const ownPlaces = own.flatMap(places);
    const root = real(this.#root);
    return (name) => {
      const path = join(root, name);
      return own.some((each) => pathsOverlap(path, each)) || places(path).some((place) => ownPlaces.some((each) => overlaps(place, each)));
    };
  }
}
