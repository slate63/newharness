import { constants, createWriteStream, rmSync } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FoundSkill } from "@newharness/protocol";
import { Turns } from "../archive/turns.ts";
import { ArchiveRefused, unpack } from "../archive/unpack.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { gitHosts, type Repository } from "../git-hosts/index.ts";
import type { Services } from "../server/services.ts";
import { parseSkill } from "../skills/format.ts";
import { newId } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

const largestArchive = 100 * 1024 * 1024, unpacked = { entries: 20_000, bytes: 500 * 1024 * 1024, ms: 120_000 };
const largestSkill = 50 * 1024 * 1024, mostFiles = 2000, largestManifest = 1024 * 1024, mostSkills = 1000;
const keptMs = 3_600_000, longestMs = 300_000, atOnce = 3;

/** One commit of a repository. */
export type At = { repository: Repository; commit: string };
/** An unpacked repository. `missing`: paths that could not be unpacked, such as links that lead out of it. */
export type Copy = At & { folder: string; files: string; missing: readonly string[]; timer: NodeJS.Timeout | undefined };
/** The files of one skill as its author wrote them, by their path below its folder. */
export type SkillFiles = Record<string, Uint8Array>;

const tooLarge = () => new UserError("invalid", "This repository is too large to open here. Download the skill's folder and upload it.");
const holdsLink = () => new UserError("invalid", "This skill holds a link to another place, so it was not opened.");
const isSame = (a: At, b: At) => a.commit === b.commit && a.repository.address === b.repository.address && a.repository.path === b.repository.path;

/** Gives up with words for the person, and not with those of a timer. `end` lets the time go. */
export function within(ms: number): { signal: AbortSignal; stop: (reason: Error) => void; end: () => void } {
  const over = new AbortController();
  const timer = setTimeout(() => over.abort(new UserError("unavailable", "This took too long, so it was stopped. Try again later.")), ms);
  timer.unref();
  return { signal: over.signal, stop: (reason) => over.abort(reason), end: () => clearTimeout(timer) };
}

/** The unpacked repositories: at most one for each person, for an hour, outside of their own folder. */
export class Copies {
  readonly #s: Services;
  readonly #folder: string;
  readonly #turns = new Turns(atOnce);
  readonly #kept = new Map<string, Copy>();
  readonly #closing = new AbortController();
  constructor(services: Services) { this.#s = services; this.#folder = join(services.config.dataDir, "fetched"); }

  /** Nothing of an earlier run is of use, because nobody knows any more what it was. */
  start(): void { rmSync(this.#folder, { recursive: true, force: true }); }
  close(): void {
    this.#closing.abort(new UserError("unavailable", "The server is stopping."));
    for (const { timer } of this.#kept.values()) clearTimeout(timer);
    this.#kept.clear();
    this.start();
  }

  /** Works with the files of one commit, and fetches them if they are not here. A person's next request waits until `work` is done. */
  async use<T>(space: UserSpace, at: At, work: (copy: Copy) => Promise<T>): Promise<T> {
    const time = within(longestMs), signal = AbortSignal.any([time.signal, this.#closing.signal]);
    try {
      const endTurn = await this.#turns.take(space.id, signal, () => signal.reason as Error);
      try {
        const kept = this.#kept.get(space.id);
        return await work(kept && isSame(kept, at) ? kept : await this.#fetch(space, at, signal));
      } finally { endTurn(); }
    } finally { time.end(); }
  }
  /** Deletes a person's copy. With `only`, that one and none that came after it. */
  async drop(userId: string, only?: Copy): Promise<void> {
    if (this.#closing.signal.aborted) return;
    const endTurn = await this.#turns.take(userId, this.#closing.signal, () => this.#closing.signal.reason as Error);
    try { if (!only || this.#kept.get(userId) === only) await this.#remove(userId); } finally { endTurn(); }
  }
  async #remove(userId: string): Promise<void> {
    clearTimeout(this.#kept.get(userId)?.timer);
    this.#kept.delete(userId);
    await rm(join(this.#folder, userId), { recursive: true, force: true });
  }

  async #fetch(space: UserSpace, { repository, commit }: At, signal: AbortSignal): Promise<Copy> {
    await this.#remove(space.id);
    const folder = join(this.#folder, space.id, newId()), archive = join(folder, "archive.zip"), files = join(folder, "files");
    let free = await this.#s.disk.ensureRoom(space.id, largestArchive);
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // Counted here as well, so that the person reads what to do instead of the size of an answer.
      const body = await gitHosts(this.#s).archive(space, repository, commit, { mostBytes: largestArchive * 2, purpose: "plugin", signal });
      let size = 0;
      const counted = async function* (parts: AsyncIterable<Uint8Array>) { for await (const part of parts) { size += part.length; if (size > largestArchive) throw tooLarge(); yield part; } };
      await pipeline(Readable.from(body), counted, createWriteStream(archive, { flags: "wx", mode: 0o600 }), { signal });
      const { names } = await unpack(archive, "zip", files, unpacked, { signal, room: async (more) => { free(); free = await this.#s.disk.ensureRoom(space.id, more); } });
      await rm(archive, { force: true });
      // The archive of a git host has one top folder, whose contents were unpacked.
      const copy: Copy = { repository, commit, folder, files, missing: names.map((name) => name.slice(name.indexOf("/") + 1)), timer: undefined };
      copy.timer = setTimeout(() => { this.drop(space.id, copy).catch(() => { /* The server is stopping, which deletes it too. */ }); }, keptMs);
      copy.timer.unref();
      this.#kept.set(space.id, copy);
      return copy;
    } catch (error) {
      await rm(join(this.#folder, space.id), { recursive: true, force: true });
      if (signal.aborted) throw signal.reason;
      if (error instanceof ArchiveRefused && (error.why === "entries" || error.why === "bytes")) throw tooLarge();
      if (["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new UserError("unavailable", "There is no room left on the server. Nothing was changed.");
      throw error;
    } finally { free(); }
  }
}

/** The steps of a folder's path; undefined for one that no repository can have. */
function stepsOf(folder: string): string[] | undefined {
  const steps = folder === "" ? [] : folder.split("/");
  return steps.some((step) => step === "" || step === "." || step === ".." || /[\\\p{Cc}]/u.test(step)) ? undefined : steps;
}
/** Where a folder of the copy is on the disk. No link is followed on the way. Undefined when it is not there. */
async function placeIn({ files }: Copy, folder: string): Promise<string | undefined> {
  let at = files;
  const steps = stepsOf(folder);
  if (!steps) return undefined;
  for (const step of steps) {
    at = join(at, step);
    if (!(await lstat(at).catch(() => undefined))?.isDirectory()) return undefined;
  }
  return at;
}
/** A file of the copy, or undefined when it is larger than `most`. Measured and read through one handle, so both are of the same file. A link is not followed. */
async function readUpTo(path: string, most: number): Promise<Buffer | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return (await file.stat()).size > most ? undefined : await file.readFile(); } finally { await file.close(); }
}
const isManifest = (name: string) => name === "SKILL.md" || name === "skill.md";

/**
 * The skills below a folder of the copy, by their folders. Folders that begin with a dot are passed over: other tools keep copies there. A
 * folder that was asked for and is a skill itself is the only one.
 */
export async function skillsIn(copy: Copy, base: string): Promise<FoundSkill[]> {
  const start = await placeIn(copy, base), found: FoundSkill[] = [];
  if (start === undefined) throw new UserError("not-found", "This repository has no such folder.");
  const waiting = [{ path: start, folder: base }];
  for (let next = waiting.shift(); next && found.length < mostSkills; next = waiting.shift()) {
    const { path, folder } = next, entries = (await readdir(path, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
    const manifest = entries.find((entry) => entry.isFile() && isManifest(entry.name));
    if (manifest) found.push(await describe(join(path, manifest.name), folder, folder.split("/").at(-1) || (copy.repository.path.split("/").at(-1) ?? "")));
    if (manifest && base !== "" && folder === base) return found;
    for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".")) waiting.push({ path: join(path, entry.name), folder: folder ? `${folder}/${entry.name}` : entry.name });
  }
  if (!found.length) throw new UserError("not-found", "There is no skill in this repository.");
  return found;
}
async function describe(file: string, folder: string, name: string): Promise<FoundSkill> {
  const broken = (problem: string): FoundSkill => ({ folder, name: name.slice(0, 64), description: "", licence: "", tokens: 0, problem });
  const text = await readUpTo(file, largestManifest);
  if (!text) return broken("Its SKILL.md is too large.");
  try {
    const { header, instructions } = parseSkill(text.toString("utf8"), name);
    return { folder, name: header.name.slice(0, 64), description: header.description.slice(0, 1024), licence: header.license.slice(0, 100), tokens: estimateTokens(instructions), problem: "" };
  } catch (error) { return broken((error as Error).message.slice(0, 300)); }
}

/** The files of one skill, or undefined when there is none in that folder. A link in it refuses it, because part of a skill must not pass for the whole. */
export async function filesOf(copy: Copy, folder: string): Promise<SkillFiles | undefined> {
  const start = await placeIn(copy, folder);
  if (start === undefined || !(await readdir(start, { withFileTypes: true })).some((entry) => entry.isFile() && isManifest(entry.name))) return undefined;
  /** At the top of a repository such names belong to its upkeep and to other tools. */
  const isUpkeep = (path: string) => /(^|\/)(\.git|\.DS_Store)(\/|$)/.test(path) || (folder === "" && path.startsWith("."));
  const files = Object.create(null) as SkillFiles, below = folder ? `${folder}/` : "";
  if (copy.missing.some((path) => path.startsWith(below) && !isUpkeep(path.slice(below.length)))) throw holdsLink();
  const waiting = [""];
  let count = 0, bytes = 0;
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    for (const entry of await readdir(join(start, next), { withFileTypes: true })) {
      const path = next ? `${next}/${entry.name}` : entry.name;
      if (isUpkeep(path)) continue;
      if (entry.isDirectory()) { waiting.push(path); continue; }
      if (!entry.isFile()) throw holdsLink();
      const content = ++count > mostFiles ? undefined : await readUpTo(join(start, path), largestSkill - bytes);
      if (!content) throw new UserError("invalid", "This is too large for a skill: at most 50 MB and 2,000 files.");
      bytes += content.length;
      files[path] = content;
    }
  }
  return files;
}

const isLicence = (name: string) => /^(licen[cs]e|copying)([.-][^/]*)?$/i.test(name);
/** Whether a skill has a licence of its own, and otherwise that of its repository. */
export async function licenceOf(copy: Copy, files: SkillFiles): Promise<{ own: boolean; text?: Uint8Array }> {
  if (Object.keys(files).some(isLicence)) return { own: true };
  const top = (await readdir(copy.files, { withFileTypes: true })).filter((entry) => entry.isFile() && isLicence(entry.name)).map((entry) => join(copy.files, entry.name)).sort()[0];
  const text = top === undefined ? undefined : await readUpTo(top, largestManifest);
  return text ? { own: false, text } : { own: false };
}
