/**
 * The plugins that are installed: their files, which nobody changes once they are there, and what is known of them. The files of a person's own lie
 * in their folder, those for everyone in the server's. Each version has a folder of its own, named after the hash of its content.
 */
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type ArchiveKind, ArchiveRefused, unpack } from "../archive/unpack.ts";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { leadsOut, noPlugin, type PluginContent, readPlugin } from "./read.ts";

export const pluginLimits = { bytes: 50 * 1024 * 1024, files: 2000 };
export const tooLargePlugin = "That is too large for a plugin: at most 50 MB and 2,000 files.";
const unpackMs = 60_000, hour = 3_600_000, day = 24 * hour;
/** How long the version before stays. */
const keptMs = 30 * day;
const lookedTooLongAgo = "This was looked at too long ago. Add it again.";
const onlyAdministrator = "Only an administrator can change a plugin for everyone.";
const ownParts = new Set(["skills", "commands", "agents", "hooks", ".claude-plugin", ".codex-plugin"]);

type Ref = { id: string; hash: string };
/** What one person had agreed to in a version. */
export type Agreed = { hooks: Ref[]; helpers: Ref[]; /** By their names in the plugin's file. */ servers: Ref[] };
/** One version, with where it came from. `url` is null for a file. */
export type Version = { hash: string; title: string; description: string; pluginVersion: string; author: string; licence: string; from: string; url: string | null; commit: string | null };
type Before = Version & { at: string; /** By person. */ agreed: Record<string, Agreed> };
type Body = Version & { checkWeekly: boolean; checkedAt: string | null; newer: string | null; installedAt: string; before: Before | null };
export type HeldPlugin = { id: string; version: number; name: string; forAll: boolean; /** For this person. */ enabled: boolean; body: Body };
export type Origin = Pick<Version, "from" | "url" | "commit"> & { /** The folder in the archive that holds the plugin, or "". */ folder: string; /** For one without a name of its own. */ name: string };
type StagedInfo = Pick<Origin, "from" | "url" | "commit" | "name"> & { at: number; hash: string };
export type Staged = { id: string; folder: string; info: StagedInfo; content: PluginContent };

/** What a version is called where somebody reads it. */
export const versionName = ({ pluginVersion, commit, hash }: Pick<Version, "pluginVersion" | "commit" | "hash">): string => pluginVersion || (commit ?? hash).slice(0, 7);

/** What an archive is called, without its ending and where it lies. */
const nameOfFile = (from: string): string => (from.replace(/[?#].*$/s, "").split("/").at(-1) ?? "").replace(/\.(zip|tar|tar\.gz|tgz)$/i, "");

export class Plugins {
  readonly #s: Services;
  readonly #shared: string;
  /** What each person has. Only this class changes it, so it is read again only after a change. */
  readonly #known = new Map<string, HeldPlugin[]>();
  readonly #contents = new Map<string, PluginContent | undefined>();
  readonly #turns = new Map<string, Promise<unknown>>();
  /** What a person has agreed to in the plugin as it is now. Set by whoever knows its parts. */
  agreedNow: (space: UserSpace, plugin: HeldPlugin) => Agreed = () => ({ hooks: [], helpers: [], servers: [] });
  constructor(services: Services) { this.#s = services; this.#shared = join(services.config.dataDir, "plugins"); }

  // Reading

  #rows(db: Database, forAll: boolean): HeldPlugin[] {
    return db.all("SELECT * FROM plugins ORDER BY name").flatMap((row) => {
      const body = JSON.parse(String(row.body)) as Body | { forAll: true };
      return "forAll" in body ? [] : [{ id: String(row.id), version: Number(row.version), name: String(row.name), forAll, enabled: row.enabled === 1, body }];
    });
  }
  /** All of this person's, also those that are switched off. Their own goes before one of the same name for everyone. */
  list(space: UserSpace): HeldPlugin[] {
    const known = this.#known.get(space.id);
    if (known) return known;
    const own = this.#rows(space.db, false), names = new Set(own.map(({ name }) => name));
    const off = new Set(space.db.all("SELECT id FROM plugins WHERE enabled = 0").map(({ id }) => String(id)));
    const all = [...own, ...this.#rows(this.#s.db, true).filter(({ name }) => !names.has(name)).map((plugin) => ({ ...plugin, enabled: !off.has(plugin.id) }))];
    this.#known.set(space.id, all);
    return all;
  }
  active(space: UserSpace): HeldPlugin[] { return this.list(space).filter(({ enabled }) => enabled); }
  find(space: UserSpace, id: string): HeldPlugin | undefined { return this.list(space).find((plugin) => plugin.id === id); }
  get(space: UserSpace, id: string): HeldPlugin { const plugin = this.find(space, id); if (!plugin) throw notFound("plugin"); return plugin; }
  #home(space: UserSpace, forAll: boolean): string { return forAll ? this.#shared : join(space.folder, "plugins"); }
  folderOf(space: UserSpace, { id, forAll, body }: HeldPlugin, version: Pick<Version, "hash"> = body): string { return join(this.#home(space, forAll), id, version.hash); }
  /** What a plugin holds. Nothing when its files are gone, such as after a backup without them. */
  content(space: UserSpace, plugin: HeldPlugin, version: Pick<Version, "hash"> = plugin.body): PluginContent | undefined {
    const folder = this.folderOf(space, plugin, version);
    if (this.#contents.has(folder)) return this.#contents.get(folder);
    let content: PluginContent | undefined;
    try { content = readPlugin(folder, plugin.name); } catch (error) { this.#s.config.log(`Plugin ${plugin.name}: ${error instanceof Error ? error.message : String(error)}`); }
    this.#contents.set(folder, content);
    return content;
  }
  /** After a change, or for a person who is gone. */
  forget(userId?: string): void { if (userId === undefined) this.#known.clear(); else this.#known.delete(userId); }
  #forgetFolder(folder: string): void { for (const key of this.#contents.keys()) if (key.startsWith(folder)) this.#contents.delete(key); }

  /** One thing at a time for each person, and for all that is for everyone. */
  async inTurn<T>(who: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(who) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.#turns.set(who, mine);
    try { return await mine; } finally { if (this.#turns.get(who) === mine) this.#turns.delete(who); }
  }

  // Looking at one before it is installed

  #stagedHome(space: UserSpace): string { return join(space.folder, "plugins", ".staged"); }
  /** Unpacks an archive beside everything else and reads what it brings. */
  async stage(space: UserSpace, archive: string, kind: ArchiveKind, { folder, name, ...origin }: Origin, signal: AbortSignal): Promise<Staged> {
    const id = randomBytes(16).toString("hex"), home = join(this.#stagedHome(space), id);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    let free = () => {};
    try {
      const all = join(home, "all"), files = join(home, "files");
      const { leftOut, only } = await unpack(archive, kind, all, { entries: pluginLimits.files, bytes: pluginLimits.bytes, ms: unpackMs }, {
        signal, room: async (more) => { free(); free = await this.#s.disk.ensureRoom(space.id, more); },
      });
      if (leftOut) throw new UserError("refused", leadsOut);
      // An archive that holds nothing but, say, the folder `skills` is a plugin with skills, and not one called so.
      const isPart = only !== undefined && ownParts.has(only);
      if (isPart) { renameSync(all, `${all}.inner`); mkdirSync(all, { mode: 0o700 }); renameSync(`${all}.inner`, join(all, only)); }
      let from = all;
      for (const step of folder.split("/").filter(Boolean)) {
        from = join(from, step);
        const found = lstatSync(from, { throwIfNoEntry: false });
        if (!found) throw new UserError("not-found", `There is no folder ${folder} in this repository.`);
        if (step === ".." || !found.isDirectory()) throw new UserError("refused", leadsOut);
      }
      renameSync(from, files);
      rmSync(all, { recursive: true, force: true });
      const content = readPlugin(files, name || (isPart ? "" : (only ?? "")) || nameOfFile(origin.from) || "plugin");
      const info: StagedInfo = { ...origin, name: content.name, at: Date.now(), hash: content.hash };
      writeFileSync(join(home, "info.json"), JSON.stringify(info), { mode: 0o600 });
      return { id, folder: files, info, content };
    } catch (error) {
      rmSync(home, { recursive: true, force: true });
      if (error instanceof ArchiveRefused) {
        if (error.why === "outside") throw new UserError("refused", leadsOut);
        if (error.why === "entries" || error.why === "bytes") throw new UserError("invalid", tooLargePlugin);
        if (error.why === "damaged") throw new UserError("invalid", noPlugin);
      }
      throw error;
    } finally { free(); }
  }
  /** One that this person looked at within the last hour. */
  staged(space: UserSpace, id: string): Staged {
    const home = join(this.#stagedHome(space), id);
    if (!/^[0-9a-f]{32}$/.test(id) || !existsSync(join(home, "info.json"))) throw new UserError("not-found", lookedTooLongAgo);
    const info = JSON.parse(readFileSync(join(home, "info.json"), "utf8")) as StagedInfo;
    if (Date.now() - info.at > hour) { this.discard(space, id); throw new UserError("not-found", lookedTooLongAgo); }
    const folder = join(home, "files");
    return { id, folder, info, content: readPlugin(folder, info.name) };
  }
  discard(space: UserSpace, id: string): void { if (/^[0-9a-f]{32}$/.test(id)) rmSync(join(this.#stagedHome(space), id), { recursive: true, force: true }); }

  /** The installed one that a plugin of this name would update. */
  before(space: UserSpace, name: string, forAll: boolean): HeldPlugin | undefined { return this.#rows(forAll ? this.#s.db : space.db, forAll).find((plugin) => plugin.name === name); }

  // Changing. Whoever calls these brings the parts of the plugin in line afterwards.

  #write(space: UserSpace, { id, name, forAll, enabled, body }: Omit<HeldPlugin, "version">): HeldPlugin {
    const text = JSON.stringify(body);
    (forAll ? this.#s.db : space.db).run(
      `INSERT INTO plugins (id, version, hash, updated_at, name, enabled, body) VALUES (?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET version = plugins.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, enabled = excluded.enabled, body = excluded.body`, id, sha256(text), now(), name, enabled ? 1 : 0, text);
    this.forget(forAll ? undefined : space.id);
    return this.#rows(forAll ? this.#s.db : space.db, forAll).find((plugin) => plugin.id === id) as HeldPlugin;
  }
  #left(plugin: HeldPlugin, people: readonly UserSpace[]): Before {
    const { checkWeekly: _weekly, checkedAt: _at, newer: _newer, installedAt: _installed, before: _before, ...version } = plugin.body;
    return { ...version, at: now(), agreed: Object.fromEntries(people.flatMap((person) => { const has = this.find(person, plugin.id); return has ? [[person.id, this.agreedNow(person, has)]] : []; })) };
  }
  /** Puts exactly what was shown in its place. `people` are those who have it. */
  install(space: UserSpace, { id: stagingId, folder, info, content }: Staged, forAll: boolean, people: readonly UserSpace[]): HeldPlugin {
    if (content.hash !== info.hash) throw new UserError("conflict", "The files changed after they were shown. Add it again.");
    if (!forAll && !this.before(space, content.name, false) && this.before(space, content.name, true)) throw new UserError("conflict", `Everyone on this server has a plugin called ${content.name} already.`);
    const existing = this.before(space, content.name, forAll);
    const id = existing?.id ?? newId();
    const { title, description, pluginVersion, author, licence, hash } = content;
    const version: Version = { hash, title, description, pluginVersion, author, licence, from: info.from, url: info.url, commit: info.commit };
    const target = join(this.#home(space, forAll), id, hash);
    const isSame = existing?.body.hash === hash;
    const before = !existing ? null : isSame ? existing.body.before : this.#left(existing, people);
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      try { renameSync(folder, target); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        // Whole or not at all, wherever the two folders lie.
        cpSync(folder, `${target}.new`, { recursive: true });
        renameSync(`${target}.new`, target);
      }
    }
    this.#forgetFolder(target);
    const plugin = this.#write(space, { id, name: content.name, forAll, enabled: existing?.enabled ?? true, body: {
      ...version, checkWeekly: info.url !== null && (existing?.body.checkWeekly ?? false), checkedAt: info.url === null ? null : now(), newer: null, installedAt: now(), before,
    } });
    this.discard(space, stagingId);
    this.#clear(space, plugin);
    return plugin;
  }
  /** Changes places with the version before, which can be undone in the same way. */
  goBack(space: UserSpace, plugin: HeldPlugin, people: readonly UserSpace[]): { plugin: HeldPlugin; agreed: Record<string, Agreed> } {
    const { before } = plugin.body;
    if (!before || !existsSync(this.folderOf(space, plugin, before))) throw new UserError("not-found", "The version before is no longer kept.");
    const { at: _at, agreed, ...version } = before;
    const { checkWeekly, checkedAt } = plugin.body;
    return { agreed, plugin: this.#write(space, { ...plugin, enabled: plugin.forAll || plugin.enabled, body: { ...version, checkWeekly: checkWeekly && version.url !== null, checkedAt, newer: null, installedAt: now(), before: this.#left(plugin, people) } }) };
  }
  switch(space: UserSpace, plugin: HeldPlugin, enabled: boolean): void {
    if (!plugin.forAll) this.#write(space, { ...plugin, enabled });
    // The row of a plugin for everyone says only what this person wants. Its name is an id, which no plugin has for a name.
    else space.db.run(
      `INSERT INTO plugins (id, version, hash, updated_at, name, enabled, body) VALUES (?, 1, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET version = plugins.version + 1, updated_at = excluded.updated_at, enabled = excluded.enabled`, plugin.id, sha256(plugin.id), now(), `for all ${plugin.id}`, enabled ? 1 : 0, JSON.stringify({ forAll: true }));
    this.forget(space.id);
  }
  note(space: UserSpace, plugin: HeldPlugin, change: Partial<Pick<Body, "checkWeekly" | "checkedAt" | "newer" | "commit">>): void {
    const now = this.#rows(plugin.forAll ? this.#s.db : space.db, plugin.forAll).find(({ id }) => id === plugin.id);
    if (now) this.#write(space, { ...now, body: { ...now.body, ...change } });
  }
  remove(space: UserSpace, { id, forAll }: HeldPlugin, people: readonly UserSpace[]): void {
    (forAll ? this.#s.db : space.db).run("DELETE FROM plugins WHERE id = ?", id);
    if (forAll) for (const person of people) person.db.run("DELETE FROM plugins WHERE id = ?", id);
    const folder = join(this.#home(space, forAll), id);
    rmSync(folder, { recursive: true, force: true });
    this.#forgetFolder(folder);
    this.forget(forAll ? undefined : space.id);
  }
  /** Refuses a member who would change what everyone has. */
  mayChange({ forAll }: Pick<HeldPlugin, "forAll">, isAdministrator: boolean): void { if (forAll && !isAdministrator) throw new UserError("refused", onlyAdministrator); }

  /** Removes the versions that nothing names any more. */
  #clear(space: UserSpace, plugin: HeldPlugin): void {
    const home = join(this.#home(space, plugin.forAll), plugin.id);
    const kept = new Set([plugin.body.hash, plugin.body.before?.hash]);
    for (const name of existsSync(home) ? readdirSync(home) : []) if (!kept.has(name)) { rmSync(join(home, name), { recursive: true, force: true }); this.#forgetFolder(join(home, name)); }
  }
  async #tidy(space: UserSpace, forAll: boolean): Promise<void> {
    const plugins = this.#rows(forAll ? this.#s.db : space.db, forAll);
    for (const plugin of plugins) {
      const { before } = plugin.body;
      this.#clear(space, before && Date.now() - Date.parse(before.at) > keptMs ? this.#write(space, { ...plugin, body: { ...plugin.body, before: null } }) : plugin);
    }
    const home = this.#home(space, forAll), known = new Set([".staged", ...plugins.map(({ id }) => id)]);
    for (const name of existsSync(home) ? readdirSync(home) : []) if (!known.has(name)) await rm(join(home, name), { recursive: true, force: true });
  }
  /** Once a day: what was only looked at, versions from long ago, and what a stop of the server left behind. */
  async upkeep(people: readonly UserSpace[]): Promise<void> {
    for (const space of people) await this.inTurn(space.id, async () => {
      const staged = this.#stagedHome(space);
      for (const name of existsSync(staged) ? readdirSync(staged) : []) if (Date.now() - lstatSync(join(staged, name)).mtimeMs > hour) await rm(join(staged, name), { recursive: true, force: true });
      await this.#tidy(space, false);
    });
    const [anyone] = people;
    if (anyone) await this.inTurn("", () => this.#tidy(anyone, true));
  }
}

const made = new WeakMap<UserSpaces, Plugins>();
export function providePlugins(services: Services): Plugins { const plugins = new Plugins(services); made.set(services.spaces, plugins); return plugins; }
/** The plugins of this server. */
export function pluginsOf({ spaces }: Pick<Services, "spaces">): Plugins {
  const plugins = made.get(spaces);
  if (!plugins) throw new Error("This server was built without plugins.");
  return plugins;
}
