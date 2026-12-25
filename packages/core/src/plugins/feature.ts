import { type Plugin, PluginScan } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { FeatureModule, UploadRoute } from "../feature.ts";
import { takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Handlers, Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";
import { Catalogues } from "./catalogues.ts";
import { commitNow, longestFetchMs, stageFrom, stageUpload } from "./fetch.ts";
import { PluginParts } from "./parts.ts";
import { compareParts, textOfPart } from "./read.ts";
import { type HeldPlugin, pluginLimits, type Plugins, providePlugins, type Staged, tooLargePlugin, versionName } from "./store.ts";

const week = 7 * 86_400_000;
const pluginUpload: UploadRoute = {
  path: "/api/plugin", id: "stagePlugin", result: PluginScan, query: ["name"], access: "change",
  text: "Shows what a plugin would bring: a .zip, .tar or .tar.gz of at most 50 MB. name is the name of the file. Nothing of it is used before a person installs it in a browser.",
};
const statuses: Partial<Record<UserError["code"], number>> = { "not-found": 404, conflict: 409, refused: 403, unavailable: 503 };
const inTime = () => AbortSignal.timeout(longestFetchMs);

class PluginDesk {
  readonly #s: Services;
  readonly #plugins: Plugins;
  readonly #parts: PluginParts;
  readonly catalogues: Catalogues;
  constructor(services: Services) {
    this.#s = services;
    this.#plugins = providePlugins(services);
    this.#parts = new PluginParts(services, this.#plugins);
    this.catalogues = new Catalogues(services);
  }
  #people(): UserSpace[] { return this.#s.accounts.users().map(({ id }) => this.#s.spaces.get(id)); }
  #having(space: UserSpace, forAll: boolean): UserSpace[] { return forAll ? this.#people() : [space]; }
  /** What is for everyone takes its turn with everybody else's. */
  #turn<T>(space: UserSpace, forAll: boolean, work: () => Promise<T>): Promise<T> { return this.#plugins.inTurn(forAll ? "" : space.id, work); }
  async #settle(people: readonly UserSpace[], pluginId?: string): Promise<void> {
    for (const person of people) { await this.#parts.settle(person); if (pluginId !== undefined) await this.#parts.restart(person, pluginId); }
    await this.#parts.told(people);
  }

  scan(space: UserSpace, { id, content, info }: Staged): PluginScan {
    const { name, title, description, pluginVersion, author, licence } = content;
    const before = this.#plugins.list(space).find((plugin) => plugin.name === name);
    const parts = compareParts(before && this.#plugins.content(space, before), content).map(({ part, change }) => this.#parts.offered(part, change));
    return { stagingId: id, name, title, description, pluginVersion, author, licence, from: info.from, commit: info.commit, parts, warnings: content.warnings, replaces: before?.id ?? null };
  }
  upload(space: UserSpace, bytes: Uint8Array, name: string): Promise<PluginScan> { return this.#turn(space, false, async () => this.scan(space, await stageUpload(this.#plugins, space, bytes, name, inTime()))); }
  stage(space: UserSpace, url: string): Promise<PluginScan> { return this.#turn(space, false, async () => this.scan(space, await stageFrom(this.#s, this.#plugins, space, url, inTime()))); }
  discard(space: UserSpace, stagingId: string): void { this.#plugins.discard(space, stagingId); }

  shown(space: UserSpace, plugin: HeldPlugin): Plugin {
    const { id, version, name, enabled, forAll, body } = plugin;
    const { title, description, pluginVersion, author, licence, from, url, commit, checkWeekly, checkedAt, newer, before, installedAt } = body;
    return { id, version, name, enabled, forAll, title, description, pluginVersion, author, licence, from, commit, checkWeekly, checkedAt, newer, installedAt, before: before && versionName(before), canLook: url !== null, parts: this.#parts.installed(space, plugin) };
  }
  async list(space: UserSpace): Promise<Plugin[]> {
    // Somebody who came after a plugin was installed for everyone has none of its MCP servers yet.
    await this.#turn(space, false, () => this.#parts.settle(space));
    return this.#plugins.list(space).map((plugin) => this.shown(space, plugin));
  }
  part(space: UserSpace, { stagingId, id, part }: { stagingId?: string | undefined; id?: string | undefined; part: string }): { text: string; before: string | null } {
    if ((stagingId === undefined) === (id === undefined)) throw new UserError("invalid", "Name a plugin that is installed or one that was looked at.");
    const plugins = this.#plugins;
    const staged = stagingId === undefined ? undefined : plugins.staged(space, stagingId).content;
    const has = staged ? plugins.list(space).find(({ name }) => name === staged.name) : plugins.get(space, id as string);
    const installed = has && plugins.content(space, has);
    const [now, before] = [staged ?? installed, staged && installed].map((content) => { const found = content?.parts.find((each) => each.id === part); return content && found && textOfPart(content, found); });
    if (now === undefined && before === undefined) throw new UserError("not-found", "This plugin has no such part.");
    return { text: now ?? "", before: before === undefined || before === now ? null : before };
  }

  async install(space: UserSpace, stagingId: string, forAll: boolean, isAdministrator: boolean): Promise<Plugin> {
    this.#plugins.mayChange({ forAll }, isAdministrator);
    return this.#turn(space, forAll, async () => {
      const people = this.#having(space, forAll);
      const plugin = this.#plugins.install(space, this.#plugins.staged(space, stagingId), forAll, people);
      await this.#settle(people, plugin.id);
      return this.shown(space, this.#plugins.find(space, plugin.id) ?? plugin);
    });
  }
  async update(space: UserSpace, id: string, { enabled, checkWeekly }: { enabled?: boolean | undefined; checkWeekly?: boolean | undefined }, isAdministrator: boolean): Promise<Plugin> {
    const { forAll } = this.#plugins.get(space, id);
    if (checkWeekly !== undefined) this.#plugins.mayChange({ forAll }, isAdministrator);
    return this.#turn(space, forAll, async () => {
      if (checkWeekly !== undefined) {
        const plugin = this.#plugins.get(space, id);
        if (checkWeekly && plugin.body.url === null) throw new UserError("invalid", "This plugin came from a file, so there is no address to look at.");
        this.#plugins.note(space, plugin, { checkWeekly });
      }
      if (enabled !== undefined) { this.#plugins.switch(space, this.#plugins.get(space, id), enabled); await this.#settle([space], id); }
      await this.#parts.told(checkWeekly === undefined ? [space] : this.#having(space, forAll));
      return this.shown(space, this.#plugins.get(space, id));
    });
  }
  async goBack(space: UserSpace, id: string, isAdministrator: boolean): Promise<Plugin> {
    const { forAll } = this.#plugins.get(space, id);
    this.#plugins.mayChange({ forAll }, isAdministrator);
    return this.#turn(space, forAll, async () => {
      const people = this.#having(space, forAll), { agreed } = this.#plugins.goBack(space, this.#plugins.get(space, id), people);
      for (const person of people) { await this.#parts.settle(person); const its = agreed[person.id]; if (its) await this.#parts.restore(person, id, its); }
      await this.#settle(people, id);
      return this.shown(space, this.#plugins.get(space, id));
    });
  }
  async remove(space: UserSpace, id: string, isAdministrator: boolean): Promise<string> {
    const { forAll } = this.#plugins.get(space, id);
    this.#plugins.mayChange({ forAll }, isAdministrator);
    return this.#turn(space, forAll, async () => {
      const plugin = this.#plugins.get(space, id), people = this.#having(space, forAll);
      this.#plugins.remove(space, plugin, people);
      for (const person of people) this.#parts.forget(person, plugin);
      await this.#settle(people);
      return plugin.name;
    });
  }

  /** Looks for a newer version. With `show` it is unpacked, so that somebody can look at it. It never installs one. */
  async look(space: UserSpace, id: string, isAdministrator: boolean, show = true): Promise<PluginScan | null> {
    this.#plugins.mayChange(this.#plugins.get(space, id), isAdministrator);
    return this.#turn(space, false, async () => {
      const plugin = this.#plugins.get(space, id), { url, commit, hash } = plugin.body;
      if (url === null) throw new UserError("invalid", "This plugin came from a file, so there is no address to look at.");
      const note = (change: { newer: string | null; commit?: string | null }) => { this.#plugins.note(space, plugin, { checkedAt: now(), ...change }); for (const person of this.#having(space, plugin.forAll)) this.#s.bus.toUser(person.id, { type: "plugins.changed" }); };
      const latest = await commitNow(this.#s, space, url, inTime());
      if (latest !== null && latest === commit) { note({ newer: null }); return null; }
      if (latest !== null && !show) { note({ newer: latest.slice(0, 7) }); return null; }
      const staged = await stageFrom(this.#s, this.#plugins, space, url, inTime(), latest ?? undefined);
      // Another commit that changed nothing of the plugin.
      if (staged.content.hash === hash) { this.discard(space, staged.id); note({ newer: null, ...(latest !== null && { commit: latest }) }); return null; }
      if (staged.content.name !== plugin.name) { this.discard(space, staged.id); throw new UserError("conflict", `At this address there is now a plugin called ${staged.content.name}. Add it by its address if you want it.`); }
      note({ newer: versionName({ ...staged.content, commit: staged.info.commit }) });
      if (show) return this.scan(space, staged);
      this.discard(space, staged.id);
      return null;
    });
  }

  async start(): Promise<void> { for (const person of this.#people()) await this.#plugins.inTurn(person.id, () => this.#parts.settle(person)); }
  /** For a conversation that begins. */
  async ready(space: UserSpace): Promise<void> { if (this.#plugins.list(space).length) await this.#plugins.inTurn(space.id, () => this.#parts.settle(space)); }
  async upkeep(): Promise<void> {
    const people = this.#people();
    await this.#plugins.upkeep(people);
    if (this.#s.settings().offline) return;
    const administrator = this.#s.accounts.users().find(({ role, disabled }) => role === "administrator" && !disabled)?.id;
    const looked = new Set<string>();
    for (const { id, disabled } of this.#s.accounts.users()) {
      if (disabled) continue;
      const space = this.#s.spaces.get(id);
      for (const plugin of this.#plugins.list(space)) {
        const { checkWeekly, checkedAt } = plugin.body;
        if (!checkWeekly || looked.has(plugin.id) || (plugin.forAll && id !== administrator) || (checkedAt && Date.now() - Date.parse(checkedAt) < week)) continue;
        looked.add(plugin.id);
        try { await this.look(space, plugin.id, true, false); } catch (error) { this.#s.config.log(`Looking for a newer version of the plugin ${plugin.name}: ${error instanceof Error ? error.message : String(error)}`); }
      }
    }
  }
  forget(userId: string): void { this.#plugins.forget(userId); }
}

const handlersOf = (desk: PluginDesk): Handlers => ({
  "plugins.list": { run: (_p, { space }) => desk.list(space) },
  "plugins.stage": { run: ({ url }, { space }) => desk.stage(space, url) },
  "plugins.part": { run: (asked, { space }) => desk.part(space, asked) },
  "plugins.install": {
    sensitive: true,
    run: async ({ stagingId, forAll }, { user, space }, s) => {
      const plugin = await desk.install(space, stagingId, forAll, user.role === "administrator");
      if (forAll) s.accounts.audit(user.username, "installed a plugin for everyone", `${plugin.name} ${plugin.pluginVersion}`.trim());
      return plugin;
    },
  },
  "plugins.discard": { run: ({ stagingId }, { space }) => { desk.discard(space, stagingId); return {}; } },
  "plugins.update": { sensitive: ({ enabled }) => enabled === true, run: ({ id, ...change }, { user, space }) => desk.update(space, id, change, user.role === "administrator") },
  "plugins.look": { run: ({ id }, { user, space }) => desk.look(space, id, user.role === "administrator") },
  "plugins.goBack": {
    sensitive: true,
    run: async ({ id }, { user, space }, s) => {
      const plugin = await desk.goBack(space, id, user.role === "administrator");
      if (plugin.forAll) s.accounts.audit(user.username, "went back to the version before of a plugin for everyone", plugin.name);
      return plugin;
    },
  },
  "plugins.remove": {
    run: async ({ id }, { user, space }, s) => {
      const forAll = s.db.get("SELECT 1 AS one FROM plugins WHERE id = ?", id) !== undefined, name = await desk.remove(space, id, user.role === "administrator");
      if (forAll) s.accounts.audit(user.username, "removed a plugin for everyone", name);
      return {};
    },
  },
  "catalogues.list": { run: (_p, { space }) => desk.catalogues.list(space) },
  "catalogues.read": { run: ({ id }, { space }) => desk.catalogues.read(space, id) },
  "catalogues.save": { run: ({ url }, { space }) => desk.catalogues.save(space, url) },
  "catalogues.delete": { run: ({ id }, { space }) => { desk.catalogues.delete(space, id); return {}; } },
});

/** `POST /api/plugin?name=<file name>`: what a file would bring. */
const uploadRoute = (s: Services, desk: PluginDesk): Route => async (request, response, url, signedIn) => {
  if (request.method !== "POST" || url.pathname !== pluginUpload.path) return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body)); return true; };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return answer(401, { problem: "Sign in first." });
  const bytes = await takeBody(request, pluginLimits.bytes);
  if (!bytes) return answer(413, { problem: tooLargePlugin });
  try { return answer(200, await desk.upload(caller.space, bytes, url.searchParams.get("name") ?? "")); } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return answer(statuses[error.code] ?? 400, { problem: error.message });
  }
};

export const pluginsFeature: FeatureModule = {
  name: "plugins",
  create: (services) => {
    const desk = new PluginDesk(services);
    return {
      handlers: handlersOf(desk), routes: [uploadRoute(services, desk)], uploads: [pluginUpload],
      hooks: { prefixParts: async (space) => { await desk.ready(space); return []; } },
      start: () => desk.start(), upkeep: () => desk.upkeep(), remove: (userId) => desk.forget(userId),
    };
  },
};
