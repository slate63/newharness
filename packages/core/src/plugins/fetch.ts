/** Fetches plugins and lists of them. Each host is open only while something comes from it, and only for this purpose. */
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { hostMatches } from "@newharness/nethelper";
import { type ArchiveKind, archiveKind } from "../archive/unpack.ts";
import { portOf } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { gitHosts, type Repository } from "../git-hosts/index.ts";
import { noKind } from "../git-hosts/kinds.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { pluginLimits, type Plugins, type Staged, tooLargePlugin } from "./store.ts";

export const addTheFile = "Download the file and add it.";
const purpose = "plugin" as const;
/** For all of it, however slowly it comes. */
export const longestFetchMs = 10 * 60_000;

/** `Not one of the git hosts` is said in the words for this place. */
async function asked<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (error) { throw error instanceof UserError && error.message === noKind ? new UserError("invalid", addTheFile) : error; }
}
export type Place = { kind: "zip"; url: URL } | { kind: "repository"; repository: Repository; ref: string | null; folder: string };
/** Where an address leads. Without encryption only what the administrator listed as private is reached: anybody on the way could change the files. */
export function placeAt(s: Pick<Services, "settings" | "spaces">, address: string): Place {
  const url = URL.parse(address.trim());
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) throw new UserError("invalid", addTheFile);
  if (url.protocol === "http:" && !s.settings().allowedPrivate.some((entry) => hostMatches(entry, url.hostname, portOf(url)))) throw new UserError("refused", "This address begins with http, so anybody on the way could change the files. Use one with https.");
  if (/\.zip$/i.test(url.pathname)) { url.hash = ""; return { kind: "zip", url }; }
  const found = gitHosts(s).parse(address);
  if (!found) throw new UserError("invalid", addTheFile);
  return { kind: "repository", ...found };
}
/** `HEAD` in an address stands for the first branch, which not every host knows by that name. */
export async function commitAt(s: Services, space: UserSpace, { repository, ref }: Extract<Place, { kind: "repository" }>, signal: AbortSignal): Promise<string> {
  return (await asked(gitHosts(s).commitOf(space, repository, ref === "HEAD" ? null : ref, { purpose, signal }))).commit;
}

/** Keeps an archive in a file while `work` reads it. */
async function withFile<T>(space: UserSpace, fill: (path: string) => Promise<void>, work: (path: string) => Promise<T>): Promise<T> {
  const folder = join(space.folder, "tmp"), path = join(folder, `plugin-${randomBytes(8).toString("hex")}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  try { await fill(path); return await work(path); } finally { rmSync(path, { force: true }); }
}
/** One from a file that the person uploaded. */
export function stageUpload(plugins: Plugins, space: UserSpace, bytes: Uint8Array, fileName: string, signal: AbortSignal): Promise<Staged> {
  const kind = archiveKind(fileName);
  if (kind !== "zip" && kind !== "tar" && kind !== "tar.gz") throw new UserError("invalid", "A plugin comes as a .zip, .tar or .tar.gz file.");
  const from = fileName.replace(/[\p{C}/\\]+/gu, " ").trim().slice(0, 200);
  return withFile(space, async (path) => { writeFileSync(path, bytes, { mode: 0o600, flag: "wx" }); }, (path) => plugins.stage(space, path, kind, { from, url: null, commit: null, folder: "", name: "" }, signal));
}
/** One from an address, as it is there now or at the commit given. */
export async function stageFrom(s: Services, plugins: Plugins, space: UserSpace, address: string, signal: AbortSignal, commit?: string): Promise<Staged> {
  const place = placeAt(s, address), url = address.trim();
  const release = await s.disk.ensureRoom(space.id, pluginLimits.bytes);
  const save = async (body: AsyncIterable<Uint8Array>, path: string) => {
    try { await pipeline(Readable.from(body), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal }); } catch (error) {
      if (error instanceof UserError && error.message.includes(" is larger than ")) throw new UserError("invalid", tooLargePlugin);
      throw error;
    }
    if (statSync(path).size === 0) throw new UserError("unavailable", "The host sent an empty file.");
  };
  const stage = (path: string, kind: ArchiveKind, its: { commit: string | null; folder: string; name: string }) => { release(); return plugins.stage(space, path, kind, { from: url, url, ...its }, signal); };
  try {
    if (place.kind === "zip") {
      const { origin, hostname, pathname, search } = place.url;
      return await withFile(space, async (path) => {
        // Where the address leads on to another host, nothing is followed.
        const { status, body, end } = await gitHosts(s).requests.send({ space, address: new URL(origin), adapter: { name: hostname, base: (to) => to, headers: () => ({}) }, signIn: undefined, purpose, signal }, `${pathname}${search}`, { mostBytes: pluginLimits.bytes });
        if (status !== 200) { await end(); throw new UserError("not-found", `${hostname} has no such file.`); }
        await save(body, path);
      }, (path) => stage(path, "zip", { commit: null, folder: "", name: "" }));
    }
    // The one folder in such an archive carries the commit in its name.
    const { repository, folder } = place, name = folder.split("/").at(-1) || (repository.path.split("/").at(-1) ?? ""), at = commit ?? (await commitAt(s, space, place, signal));
    return await withFile(space, async (path) => save(await asked(gitHosts(s).archive(space, repository, at, { mostBytes: pluginLimits.bytes, purpose, signal })), path), (path) => stage(path, "zip", { commit: at, folder, name }));
  } finally { release(); }
}

/** Whether there is a newer version than the installed one, without fetching it where the host can tell. */
export async function commitNow(s: Services, space: UserSpace, address: string, signal: AbortSignal): Promise<string | null> {
  const place = placeAt(s, address);
  return place.kind === "zip" ? null : commitAt(s, space, place, signal);
}
