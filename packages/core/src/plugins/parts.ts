/** Puts what a plugin brings among the skills, helpers, hooks and MCP servers of each person who has it, and takes it away again. */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type PluginPart, serverSlug } from "@newharness/protocol";
import { Agreements } from "../agreements/agreements.ts";
import type { ConnectorSource } from "../connectors/manager.ts";
import { isBuiltInName } from "../built-in/server.ts";
import { UserError } from "../errors.ts";
import { helpersOf } from "../helpers/own.ts";
import { type Covered, agreedHook, hookIdOf, hooksOf } from "../hooks/store.ts";
import type { Services } from "../server/services.ts";
import type { BroughtSkill } from "../skills/library.ts";
import { loadTimeCommands } from "../skills/format.ts";
import type { UserSpace } from "../users/space.ts";
import { type PartRead, type PluginContent, commandName, coveredBy, parsePluginSkill, placeOf, reachesFolder } from "./read.ts";
import type { Agreed, HeldPlugin, Plugins } from "./store.ts";

/** The kind of agreement to an MCP server of a plugin. */
export const agreedPluginServer = "mcp-plugin";
const subjectOf = (pluginId: string, key: string): string => `${pluginId}/${key}`;
const gone = "The plugin of this MCP server is no longer installed.";
const usable = (part: PartRead): boolean => part.problem === "";

/** Worked out once for each version, whose files stay as they are. */
const skillsOf = new WeakMap<PluginContent, BroughtSkill[]>(), coveredOf = new WeakMap<PluginContent, Covered[]>();

function skillsIn(pluginId: string, content: PluginContent): BroughtSkill[] {
  const known = skillsOf.get(content);
  if (known) return known;
  const skills = content.parts.filter((part) => usable(part) && (part.type === "skill" || part.type === "command")).map((part): BroughtSkill => {
    const isCommand = part.type === "command", [main = ""] = part.files;
    const parsed = parsePluginSkill(readFileSync(join(content.folder, main), "utf8"), { name: part.name, folderName: isCommand ? commandName(main) : part.key, isCommand, plugin: content.name });
    const files = isCommand ? [{ path: "SKILL.md", host: join(content.folder, main) }] : part.files.map((file) => ({ path: file.split("/").slice(2).join("/"), host: join(content.folder, file) }));
    // Its commands can run any file of the plugin, so another version is another matter.
    const reaches = loadTimeCommands(parsed.instructions).some(reachesFolder(content.name)) ? content.hash : "";
    return { id: `${pluginId}/${part.id}`, parsed, hash: part.hash, files, reaches };
  });
  skillsOf.set(content, skills);
  return skills;
}

export class PluginParts {
  readonly #s: Services;
  readonly #plugins: Plugins;
  constructor(services: Services, plugins: Plugins) {
    this.#s = services;
    this.#plugins = plugins;
    const { skills, workspaces, connectors } = services;
    const active = (space: UserSpace) => plugins.active(space).flatMap((plugin) => { const content = plugins.content(space, plugin); return content ? [{ plugin, content }] : []; });
    skills.brought = (space) => active(space).flatMap(({ plugin, content }) => skillsIn(plugin.id, content));
    workspaces.alsoReads = (space) => active(space).map(({ content }) => ({ inside: placeOf(content.name), host: content.folder, writable: false }));
    helpersOf(services).sources.push({
      source: "plugin", prefix: (space, placeId) => `${plugins.find(space, placeId)?.name ?? ""}:`,
      list: (space) => active(space).flatMap(({ plugin, content }) => content.parts.filter(({ type }) => type === "helper")
        .map((part) => { const [file = ""] = part.files; return { placeId: plugin.id, file: basename(file), bytes: readFileSync(join(content.folder, file)) }; })),
    });
    hooksOf(services).sources.push({
      source: "plugin", isOff: (space, placeId) => plugins.find(space, placeId)?.enabled === false,
      list: (space) => active(space).flatMap(({ plugin, content }) => (content.hooksFile === null ? [] : [{
        placeId: plugin.id, file: content.hooksFile, text: readFileSync(join(content.folder, content.hooksFile), "utf8"), folder: placeOf(content.name), reaches: reachesFolder(content.name),
        files: () => { const covered = coveredOf.get(content) ?? coveredBy(content.folder, content.hooksFile); coveredOf.set(content, covered); return covered; },
      }])),
    });
    plugins.agreedNow = (space, plugin) => this.#agreedNow(space, plugin);

    // A server of a workspace is judged by whoever did so before.
    const others = connectors.sourceProblem;
    connectors.sourceProblem = (userId, source) => {
      if (source.kind !== "plugin") return others(userId, source);
      const found = this.#serverOf(userId, source);
      if (!found) return gone;
      const { plugin, part, agreed } = found;
      if (!plugin.enabled) return `The plugin ${plugin.name} is switched off, and this MCP server with it.`;
      if (part.problem) return part.problem;
      return agreed ? undefined : `The user has to look at the MCP server ${part.name} of the plugin ${plugin.name} and agree to it before it can be used.`;
    };
    connectors.sourceAwaits = (userId, source) => { const found = this.#serverOf(userId, source); return found !== undefined && found.plugin.enabled && usable(found.part) && !found.agreed; };
    connectors.sourceAgreed = (userId, source) => {
      if (source.kind !== "plugin") return;
      const found = this.#serverOf(userId, source);
      if (!found) throw new UserError("refused", gone);
      if (!found.plugin.enabled) throw new UserError("refused", `The plugin ${found.plugin.name} is switched off.`);
      if (!usable(found.part)) throw new UserError("refused", found.part.problem);
      if (found.part.text !== source.shown) throw new UserError("conflict", "The MCP server changed since you looked. Read it again before you agree.");
      new Agreements(services.spaces.get(userId).db).agree(agreedPluginServer, subjectOf(source.id, source.key), found.part.hash);
    };
    connectors.pluginPlace = (userId, id) => {
      const space = services.spaces.get(userId), plugin = plugins.find(space, id);
      return plugin && { name: plugin.name, host: plugins.folderOf(space, plugin), inside: placeOf(plugin.name) };
    };
  }

  #serverOf(userId: string, { id, key }: Pick<ConnectorSource, "id" | "key">): { plugin: HeldPlugin; part: PartRead; agreed: boolean } | undefined {
    const space = this.#s.spaces.get(userId), plugin = this.#plugins.find(space, id);
    const part = plugin && this.#plugins.content(space, plugin)?.parts.find((each) => each.type === "mcp-server" && each.key === key && each.draft);
    return plugin && part ? { plugin, part, agreed: new Agreements(space.db).agreed(agreedPluginServer, subjectOf(id, key), part.hash) } : undefined;
  }
  #agreedNow(space: UserSpace, plugin: HeldPlugin): Agreed {
    const agreements = new Agreements(space.db);
    return {
      hooks: hooksOf(this.#s).switchedOn(space, plugin.id), helpers: helpersOf(this.#s).switchedOn(space, plugin.id),
      servers: (this.#plugins.content(space, plugin)?.parts ?? []).filter((part) => part.type === "mcp-server" && agreements.agreed(agreedPluginServer, subjectOf(plugin.id, part.key), part.hash)).map(({ key, hash }) => ({ id: key, hash })),
    };
  }

  /** Why programs of plugins cannot run here, or "". */
  #noPrograms(): string { const sandbox = this.#s.sandbox(); return sandbox.available ? "" : `MCP servers that are programs cannot run here: ${sandbox.reason}`; }
  #facts({ id, type, name, about, hash, actsAlone, problem }: PartRead): Omit<PluginPart, "state" | "change" | "itemId"> { return { id, type, name, about, hash, actsAlone, why: problem }; }
  /** A part of one that is not installed yet. */
  offered(part: PartRead, change: PluginPart["change"]): PluginPart {
    const facts = this.#facts(part), isProgram = part.draft?.transport.type === "program", noPrograms = isProgram ? this.#noPrograms() : "";
    if (!usable(part) || noPrograms) return { ...facts, why: facts.why || noPrograms, change, itemId: null, state: "unusable" };
    const needs = part.draft?.wanted.some(({ required, initial }) => required && !initial) ? "needs-values" as const : part.actsAlone || part.type === "helper" ? "needs-agreement" as const : "ready" as const;
    return { ...facts, change, itemId: null, state: needs };
  }
  /** The parts of one that is installed, as they are for this person now. */
  installed(space: UserSpace, plugin: HeldPlugin): PluginPart[] {
    const parts = this.#plugins.content(space, plugin)?.parts ?? [];
    if (!plugin.enabled) return parts.map((part) => ({ ...this.offered(part, "same"), ...(usable(part) && { state: "ready" as const }) }));
    const agreements = new Agreements(space.db);
    const skills = new Map(this.#s.skills.library(space).list(null).map((skill) => [skill.id, skill]));
    const helpers = helpersOf(this.#s).list(space, {}).filter(({ placeId }) => placeId === plugin.id);
    const servers = new Map(this.#s.connectors.ofSource(space.id, "plugin").filter(({ source }) => source.id === plugin.id).map(({ id, source }) => [source.key, id]));
    return parts.map((part): PluginPart => {
      const its = this.offered(part, "same");
      if (its.state === "unusable") return { ...its, itemId: servers.get(part.key) ?? null };
      switch (part.type) {
        case "skill": case "command": {
          const skill = skills.get(`plugin::${plugin.id}/${part.id}`);
          return { ...its, itemId: skill?.id ?? null, state: part.actsAlone && !skill?.loadConsent ? "needs-agreement" : "ready" };
        }
        case "helper": { const helper = helpers.find(({ name }) => name === part.name); return { ...its, itemId: helper?.id ?? null, state: helper?.enabled ? "ready" : "needs-agreement" }; }
        case "hook": { const itemId = hookIdOf("plugin", plugin.id, part.key); return { ...its, itemId, state: agreements.agreed(agreedHook, itemId, part.hash) ? "ready" : "needs-agreement" }; }
        case "mcp-server": {
          const itemId = servers.get(part.key) ?? null;
          if (itemId === null) return its;
          const { state, missingValues } = this.#s.connectors.describe(space.id, itemId);
          const isAgreed = agreements.agreed(agreedPluginServer, subjectOf(plugin.id, part.key), part.hash);
          return { ...its, itemId, state: missingValues.length ? "needs-values" : !isAgreed || state === "needs-consent" ? "needs-agreement" : "ready" };
        }
        case "other": return its;
      }
    });
  }

  /**
   * Brings what is saved for a person in line with their plugins: an MCP server for each entry of each plugin, the addresses of hooks, and nothing
   * of a plugin that is gone. It changes nothing where all is in line, so it may be called at any time.
   */
  async settle(space: UserSpace): Promise<void> {
    const { connectors, config } = this.#s;
    for (const plugin of this.#plugins.active(space)) hooksOf(this.#s).settle(space, plugin.id);
    const attempt = async (what: string, work: () => Promise<unknown>) => { try { await work(); } catch (error) { config.log(`Plugins, ${what}: ${error instanceof Error ? error.message : String(error)}`); } };
    const wanted = this.#plugins.list(space).flatMap((plugin) => (this.#plugins.content(space, plugin)?.parts ?? []).flatMap((part) => (part.type === "mcp-server" && part.draft && usable(part) ? [{ plugin, part, draft: part.draft }] : [])));
    const isWanted = ({ id, key }: ConnectorSource) => wanted.some(({ plugin, part }) => plugin.id === id && part.key === key);
    for (const { id, name, source } of connectors.ofSource(space.id, "plugin")) if (!isWanted(source)) await attempt(`removing ${name}`, () => connectors.delete(space.id, id));
    for (const { plugin, part, draft } of wanted) {
      const there = connectors.ofSource(space.id, "plugin");
      const has = there.find(({ source }) => source.id === plugin.id && source.key === part.key);
      if (has && has.source.hash === part.hash) continue;
      const slug = serverSlug(draft.name), { transport } = draft;
      const isTaken = slug === "" || slug === "helper" || isBuiltInName(draft.name) || there.some(({ id, name, source }) => id !== has?.id && source.id === plugin.id && serverSlug(name) === slug);
      // What its file gives for a secret one, so that only the others are asked for.
      const kept = new Set(transport.type === "program" ? transport.secretEnvironment : transport.secretHeaders);
      const values = Object.fromEntries(draft.wanted.filter(({ name, initial }) => initial && kept.has(name)).map(({ name, initial }) => [name, initial]));
      await attempt(`adding ${draft.name}`, async () => {
        const saved = await connectors.save(space.id, {
          ...(has && { id: has.id }), name: has?.name ?? (isTaken ? `${draft.name}-${plugin.name}` : draft.name), scope: "personal", transport, values,
          source: { kind: "plugin", id: plugin.id, key: part.key, shown: part.text ?? "", hash: part.hash },
        });
        // On from the start, so that its page asks for what it still needs. It runs only after the person agreed.
        if (!has) await connectors.enable(space.id, saved.id, true);
      });
    }
  }
  /** Has the servers of a plugin start again, or stops them when something speaks against them now. */
  async restart(space: UserSpace, pluginId: string): Promise<void> {
    for (const { id, source } of this.#s.connectors.ofSource(space.id, "plugin")) if (source.id === pluginId) await this.#s.connectors.restart(space.id, id);
  }
  /** Agrees again to what a person had agreed to in the version that came back. */
  async restore(space: UserSpace, pluginId: string, { hooks, helpers, servers }: Agreed): Promise<void> {
    hooksOf(this.#s).restore(space, hooks);
    helpersOf(this.#s).restore(space, helpers);
    const { connectors } = this.#s;
    for (const { id, source } of connectors.ofSource(space.id, "plugin")) {
      const was = source.id === pluginId ? servers.find((each) => each.id === source.key) : undefined;
      if (!was || this.#serverOf(space.id, source)?.part.hash !== was.hash) continue;
      const { hosts, workspaces } = connectors.describe(space.id, id);
      // A host that is not allowed any more leaves it waiting for the person.
      try { await connectors.consent(space.id, id, source.shown, hosts, workspaces); } catch (error) { if (!(error instanceof UserError)) throw error; }
    }
  }
  /** Forgets everything a person chose for a plugin that is gone. */
  forget(space: UserSpace, { id, name }: HeldPlugin): void {
    hooksOf(this.#s).removePlace(space, id);
    helpersOf(this.#s).removePlace(space, id);
    new Agreements(space.db).forgetBelow(agreedPluginServer, subjectOf(id, ""));
    this.#s.skills.library(space).forgetBrought(`${name}:`);
  }
  /** Tells a person's pages, and closes or opens what the network needs. */
  async told(people: readonly UserSpace[]): Promise<void> {
    await this.#s.network.apply();
    for (const { id } of people) for (const type of ["plugins.changed", "skills.changed", "helpers.changed", "hooks.changed", "connectors.changed"] as const) this.#s.bus.toUser(id, { type });
  }
}
