import { join, posix } from "node:path";
import type { Hook, HookDraft, HookPoint } from "@newharness/protocol";
import { Agreements } from "../agreements/agreements.ts";
import { portOf } from "../connectors/config.ts";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { namesInside } from "../workspace/files.ts";
import { readInside } from "../workspace/local.ts";
import { type FileHook, type HookShape, mayDo, readHooks } from "./format.ts";

/** Where somebody works. What is left out counts as none. */
export type HookPlace = { projectId?: string | null | undefined; workspaceId?: string | null | undefined };
/** A file that an agreement covers. */
export type Covered = { path: string; bytes: Uint8Array };
/** A file of hooks. `text` is missing when it could not be read, and `problem` says why. */
export type FoundHooks = {
  placeId: string;
  /** What the listed file is called where something is wrong with it as a whole. */
  file: string;
  text?: string; problem?: string;
  /** The folder that its paths start from, as a command sees it. */
  folder: string;
  /** Whether the command can use other files of the place, which then count for the agreement. */
  reaches: (command: string) => boolean;
  /** Those files. Throws a UserError when they are too many. */
  files: () => Covered[];
};
/** Hooks that the person did not write. Asked again at every use, so it reads what is there now, and it gives only what this person may see. */
export type HookSource = { source: "workspace" | "plugin"; list: (space: UserSpace, place: HookPlace) => FoundHooks[]; /** Whether a place is there but switched off, so that its addresses are closed. */ isOff?: (space: UserSpace, placeId: string) => boolean };
/** A hook with what is needed to run it. */
export type HeldHook = Hook & { /** Null for one that the person made. */ shape: HookShape | null };
type Entry = { shown: HeldHook; covered: Covered[] };

/** The kind of agreement to a hook the person did not make. Its subject is its id. */
export const agreedHook = "hook";
/** Of one point, in one place. */
export const mostForPoint = 10;
const mostFiles = 200;
const mostBytes = 1024 * 1024;
const largestHooks = 256 * 1024;
export const tooManyFiles = "This hook brings too many files to look through.";
const noRight = (error: unknown): boolean => ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");
/** Tools around which something can happen: all that agent work and chats have. */
const knownTools = ["read", "search", "edit", "write", "run", "delegate", "todo", "find", "call_tool", "activate_skill", "ask_user", "note", "panel"];

/** Every file below a folder, without following a link. One that cannot be read, such as a link, could be changed without anybody seeing it. */
export function filesBelow(root: string, folder: string, leaveOut: (path: string) => boolean): Covered[] {
  const found: Covered[] = [];
  let size = 0, folders = 0;
  const walk = (below: string): void => {
    if (++folders > mostFiles) throw new UserError("refused", tooManyFiles);
    for (const name of namesInside(root, join(root, folder, below))) {
      const path = posix.join(below, name);
      if (name.endsWith("/")) { walk(path); continue; }
      if (leaveOut(path)) continue;
      if (found.length >= mostFiles) throw new UserError("refused", tooManyFiles);
      const bytes = readInside(root, join(root, folder, path), mostBytes + 1);
      if (!bytes) throw new UserError("refused", `This hook can use ${posix.join(folder, path)}, which is a link or no ordinary file, so nobody can look at it.`);
      size += bytes.length;
      if (size > mostBytes) throw new UserError("refused", tooManyFiles);
      found.push({ path: posix.join(folder, path), bytes });
    }
  };
  walk("");
  return found;
}

/** `.agents/hooks.json` of a workspace that the person trusts. */
function inWorkspace({ workspaceManager: manager }: Pick<Services, "workspaceManager">): HookSource {
  return {
    source: "workspace",
    list(space, { workspaceId: placeId }) {
      if (!placeId || !manager.has(space, placeId) || !manager.trusted(space, placeId)) return [];
      let root: string;
      // An offered folder can be away, or not be offered to this person any more.
      try { root = manager.folder(space, placeId); } catch (error) { if (error instanceof UserError) return []; throw error; }
      const file = ".agents/hooks.json";
      const place = {
        placeId, file, folder: ".agents",
        reaches: (command: string) => command.includes(".agents") || /^\s*["']?\.\//.test(command),
        files: () => filesBelow(root, ".agents", (path) => path === "hooks.json" || /^agents\/[^/]+\.md$/.test(path)),
      };
      try {
        const bytes = readInside(root, join(root, file), largestHooks + 1);
        return bytes ? [{ ...place, text: Buffer.from(bytes).toString("utf8") }] : [];
      } catch (error) {
        if (!noRight(error)) throw error;
        return [{ ...place, problem: "The server has no right to read this file." }];
      }
    },
  };
}

/** The parts of a hook that decide what it does, in the words of the file it is shown as. */
export const definitionOf = (hook: FileHook): string => {
  const { name, point, tools, pattern, action, seconds, required, shape, event, in: where } = hook;
  return JSON.stringify({ event, point, name, tools, pattern, in: where, action, seconds, required, shape }, null, 2);
};

/** What an agreement to it is about: all it does, and every file it can use. */
export const hashOfHook = (hook: FileHook, covered: readonly Covered[]): string => sha256(JSON.stringify([definitionOf(hook), covered.map(({ path, bytes }) => [path, sha256(bytes)])]));
/** What a hook from a file is known by. */
export const hookIdOf = (source: HookSource["source"], placeId: string, key: string): string => `${placeId}:${sha256([source, placeId, key].join("\n")).slice(0, 32)}`;

/** What people set to happen at fixed points of the work. */
export class HookStore {
  readonly #s: Pick<Services, "projects" | "workspaceManager" | "secrets" | "mayReach">;
  /** A feature adds one for what it brings. */
  readonly sources: HookSource[];
  constructor(services: Pick<Services, "projects" | "workspaceManager" | "secrets" | "mayReach">) {
    this.#s = services;
    this.sources = [inWorkspace(services)];
  }

  #secretName(id: string): string { return `hook:${id}`; }
  secretOf(space: UserSpace, id: string): string | undefined { return this.#s.secrets.get(space.id, this.#secretName(id)); }

  /** Undefined for one that comes from a file: of those the table keeps only that they are switched on. */
  #made(row: Row): Entry | undefined {
    const draft = JSON.parse(String(row.body)) as HookDraft & { hasSecret?: boolean; file?: boolean };
    if (draft.file) return undefined;
    const { hasSecret = false, ...hook } = draft;
    const placeId = row.project_id === null ? null : String(row.project_id);
    return { covered: [], shown: { ...hook, id: String(row.id), version: Number(row.version), source: placeId ? "project" : "user", placeId, enabled: row.enabled === 1, state: "ready", why: "", changed: false, hash: String(row.hash), unused: [], files: [], hasSecret, shape: null } };
  }
  #madeIn(space: UserSpace, projectId: string | null): Entry[] {
    return space.db.all("SELECT * FROM hooks WHERE coalesce(project_id, '') = ? ORDER BY place, id", projectId ?? "").flatMap((row) => this.#made(row) ?? []);
  }
  /** `only`: the files of the others are not read. */
  #ofFiles(space: UserSpace, place: HookPlace, { source, list }: HookSource, only: (id: string, hook: FileHook) => boolean = () => true): Entry[] {
    const agreements = new Agreements(space.db);
    return list(space, place).flatMap((found) => {
      const { placeId, file, folder, text } = found;
      const idOf = (key: string) => hookIdOf(source, placeId, key);
      const read = text === undefined ? { hooks: [], problem: found.problem ?? "This file cannot be read." } : readHooks(text, folder);
      /** Read once for all hooks of the file that need it. */
      let shared: { covered: Covered[]; problem: string } | undefined;
      const coveredBy = (): NonNullable<typeof shared> => {
        if (shared) return shared;
        try { shared = { covered: found.files(), problem: "" }; } catch (error) {
          if (!(error instanceof UserError) && !noRight(error)) throw error;
          shared = { covered: [], problem: error instanceof UserError ? error.message : "The server has no right to read a file that this hook can use." };
        }
        return shared;
      };
      const counted = new Map<HookPoint, number>();
      const entries = read.hooks.flatMap((hook): Entry[] => {
        const id = idOf(hook.key);
        const number = hook.problem ? 0 : (counted.get(hook.point) ?? 0) + 1;
        if (number) counted.set(hook.point, number);
        if (!only(id, hook)) return [];
        const needs = !hook.problem && hook.action.kind === "command" && found.reaches(hook.action.command);
        const { covered, problem } = needs ? coveredBy() : { covered: [], problem: "" };
        const why = hook.problem || (number > mostForPoint ? `Only the first ${mostForPoint} hooks for a point are used.` : problem);
        const hash = hashOfHook(hook, covered);
        const row = space.db.get("SELECT * FROM hooks WHERE id = ?", id);
        const agreed = !why && agreements.agreed(agreedHook, id, hash);
        const { unused, shape, name, point, tools, pattern, in: where, action, seconds, required } = hook;
        return [{ covered, shown: {
          name, point, tools, pattern, in: where, action, seconds, required, unused, shape, id, version: Number(row?.version ?? 1), source, placeId, enabled: agreed && row?.enabled === 1,
          state: why ? "unusable" : agreed ? "ready" : "needs-agreement", why, changed: !why && !agreed && agreements.anyBelow(agreedHook, id), hash, files: covered.map(({ path, bytes }) => ({ path, bytes: bytes.length })), hasSecret: false,
        } }];
      });
      if (!read.problem) return entries;
      // Something is wrong with the file as a whole, which nobody would see otherwise.
      return [...entries, { covered: [], shown: { name: file.slice(-60), point: "start", tools: [], pattern: "", in: "agent", action: { kind: "command", command: "" }, seconds: null, required: false, id: idOf("file"), version: 1, source, placeId, enabled: false, state: "unusable", why: read.problem, changed: false, hash: "", unused: [], files: [], hasSecret: false, shape: "common" } }];
    });
  }
  #get(space: UserSpace, id: string): Entry {
    const row = space.db.get("SELECT * FROM hooks WHERE id = ?", id), made = row && this.#made(row);
    if (made) return made;
    const [placeId, rest] = id.split(":");
    const entry = placeId && rest ? this.sources.flatMap((source) => this.#ofFiles(space, { workspaceId: placeId }, source, (each) => each === id)).find(({ shown }) => shown.id === id) : undefined;
    if (!entry) throw notFound("hook");
    return entry;
  }

  /** All of this place in the order in which they run, also those that are off or cannot be used. */
  list(space: UserSpace, place: HookPlace): HeldHook[] {
    if (place.projectId) this.#s.projects.get(space, place.projectId);
    if (place.workspaceId) this.#s.workspaceManager.name(space, place.workspaceId);
    return [...this.#madeIn(space, null), ...(place.projectId ? this.#madeIn(space, place.projectId) : []), ...this.sources.flatMap((source) => this.#ofFiles(space, place, source))].map(({ shown }) => shown);
  }
  get(space: UserSpace, id: string): HeldHook { return this.#get(space, id).shown; }
  read(space: UserSpace, id: string): { hash: string; definition: string; files: { path: string; bytes: number; text: string | null }[] } {
    const { shown, covered } = this.#get(space, id);
    const { name, point, tools, pattern, action, seconds, required, in: where, unused } = shown;
    return {
      hash: shown.hash, definition: JSON.stringify({ name, point, tools, pattern, in: where, action, seconds, required, ...(unused.length ? { unused } : {}) }, null, 2),
      files: covered.map(({ path, bytes }) => {
        let text: string | null = null;
        // Only a text that is shown as it is may count as looked at.
        try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); if (text.includes("\0")) text = null; } catch { /* No text. */ }
        return { path, bytes: bytes.length, text };
      }),
    };
  }

  /** Those switched on for a point, in the order in which they run. `changed` are those that somebody agreed to with other content: they are switched off here. */
  at(space: UserSpace, conversation: HookPlace & { kind: "agent" | "chat" }, point: HookPoint): { hooks: HeldHook[]; changed: HeldHook[] } {
    // Nearly always there are none, and this is asked before and after every call.
    if (!space.db.get("SELECT 1 AS one FROM hooks WHERE enabled = 1 LIMIT 1")) return { hooks: [], changed: [] };
    const on = new Set(space.db.all("SELECT id FROM hooks WHERE enabled = 1").map(({ id }) => String(id)));
    const place = { projectId: conversation.projectId, workspaceId: conversation.workspaceId };
    const found = [
      ...this.#madeIn(space, null), ...(place.projectId ? this.#madeIn(space, place.projectId) : []),
      ...this.sources.flatMap((source) => this.#ofFiles(space, place, source, (id, hook) => on.has(id) && hook.point === point && !hook.problem)),
    ].map(({ shown }) => shown).filter((hook) => hook.point === point && (hook.in === "both" || hook.in === conversation.kind));
    const changed = found.filter((hook) => hook.changed);
    for (const { id } of changed) space.db.run("UPDATE hooks SET enabled = 0, version = version + 1, updated_at = ? WHERE id = ?", now(), id);
    return { hooks: found.filter((hook) => hook.enabled && hook.state === "ready"), changed };
  }

  #checked(space: UserSpace, given: HookDraft): HookDraft {
    const { point, action } = given;
    if (!mayDo(point, action.kind)) throw new UserError("invalid", "A hook cannot do this at that point.");
    const aroundTools = point === "before-tool" || point === "after-tool";
    const unknown = given.tools.find((tool) => !knownTools.includes(tool));
    if (unknown !== undefined) throw new UserError("invalid", `There is no tool ${unknown}.`);
    if ((action.kind === "command" || action.kind === "helper") && given.in !== "agent") throw new UserError("invalid", "This works only in agent work.");
    if (action.kind === "address") this.checkAddress(space, action.url);
    return { ...given, tools: aroundTools ? [...new Set(given.tools)] : [], pattern: aroundTools ? given.pattern.trim() : "", required: given.required && point === "before-tool" && (action.kind === "command" || action.kind === "address") };
  }
  checkAddress(space: UserSpace, address: string): URL {
    const url = URL.parse(address);
    if (!url || !/^https?:$/.test(url.protocol)) throw new UserError("invalid", "This is not a web address.");
    if (url.username || url.password) throw new UserError("invalid", "An address with a user name or password in it is not used.");
    if (!this.#s.mayReach(space.id, url.hostname, portOf(url))) throw new UserError("refused", "This address is not allowed on this server. Ask the administrator.");
    return url;
  }
  save(space: UserSpace, { id: given, projectId, hook, secret }: { id?: string | undefined; projectId?: string | null | undefined; hook: HookDraft; secret?: string | null | undefined }): HeldHook {
    const before = given === undefined ? undefined : this.#get(space, given).shown;
    if (before && before.source !== "user" && before.source !== "project") throw new UserError("refused", "This hook comes from a file, so it cannot be changed here.");
    const placeId = projectId === undefined ? (before?.placeId ?? null) : projectId;
    if (placeId) this.#s.projects.get(space, placeId);
    const draft = this.#checked(space, hook);
    if (this.#madeIn(space, placeId).filter(({ shown }) => shown.id !== before?.id && shown.point === draft.point).length >= mostForPoint) throw new UserError("refused", `There are ${mostForPoint} hooks for this point already. Delete one first.`);
    const id = before?.id ?? newId();
    const isAddress = draft.action.kind === "address";
    const hasSecret = isAddress && (secret === undefined ? before?.hasSecret === true : secret !== null);
    if (hasSecret && secret) this.#s.secrets.set(space.id, this.#secretName(id), secret);
    else if (!hasSecret && before?.hasSecret) this.#s.secrets.delete(space.id, this.#secretName(id));
    const body = JSON.stringify({ ...draft, hasSecret });
    if (before) space.db.run("UPDATE hooks SET version = version + 1, hash = ?, updated_at = ?, project_id = ?, body = ? WHERE id = ?", sha256(body), now(), placeId, body, id);
    else space.db.run("INSERT INTO hooks (id, version, hash, updated_at, project_id, enabled, place, body) VALUES (?, 1, ?, ?, ?, 1, (SELECT coalesce(max(place), 0) + 1 FROM hooks), ?)", id, sha256(body), now(), placeId, body);
    return this.#get(space, id).shown;
  }
  #switch(space: UserSpace, { id, hash, action }: HeldHook, enabled: boolean): void {
    const body = JSON.stringify({ file: true, ...(action.kind === "address" ? { url: action.url } : {}) });
    space.db.run(
      `INSERT INTO hooks (id, version, hash, updated_at, project_id, enabled, place, body) VALUES (?, 1, ?, ?, NULL, ?, 0, ?)
       ON CONFLICT (id) DO UPDATE SET version = hooks.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, enabled = excluded.enabled, body = excluded.body`, id, hash, now(), enabled ? 1 : 0, body);
  }
  update(space: UserSpace, id: string, enabled: boolean): HeldHook {
    const { shown } = this.#get(space, id);
    if (shown.shape === null) space.db.run("UPDATE hooks SET version = version + 1, updated_at = ?, enabled = ? WHERE id = ?", now(), enabled ? 1 : 0, id);
    else {
      if (enabled && shown.state !== "ready") throw new UserError("refused", shown.why || "Look at this hook and agree to it first.");
      this.#switch(space, shown, enabled);
    }
    return this.#get(space, id).shown;
  }
  agree(space: UserSpace, id: string, hash: string): HeldHook {
    const { shown } = this.#get(space, id);
    if (shown.shape === null) throw new UserError("invalid", "You made this hook yourself.");
    if (shown.state === "unusable") throw new UserError("refused", shown.why);
    if (shown.hash !== hash) throw new UserError("conflict", "This hook changed. Look at it again.");
    if (shown.action.kind === "address") this.checkAddress(space, shown.action.url);
    space.db.transaction(() => { new Agreements(space.db).agree(agreedHook, id, hash); this.#switch(space, shown, true); });
    return this.#get(space, id).shown;
  }
  delete(space: UserSpace, id: string): void {
    const { shown } = this.#get(space, id);
    if (shown.shape !== null) throw new UserError("refused", "This hook comes from a file, so it cannot be deleted here. You can switch it off.");
    if (shown.hasSecret) this.#s.secrets.delete(space.id, this.#secretName(id));
    space.db.run("DELETE FROM hooks WHERE id = ?", id);
  }
  /** The hooks of a place that are switched on, with what was agreed to. */
  switchedOn(space: UserSpace, placeId: string): { id: string; hash: string }[] {
    return space.db.all("SELECT id, hash FROM hooks WHERE enabled = 1 AND starts_with(id, ?)", `${placeId}:`).map(({ id, hash }) => ({ id: String(id), hash: String(hash) }));
  }
  /** Agrees again to what the person had agreed to, for a place that is as it was then. */
  restore(space: UserSpace, before: readonly { id: string; hash: string }[]): void {
    for (const { id, hash } of before) {
      let now: HeldHook;
      try { now = this.#get(space, id).shown; } catch (error) { if (error instanceof UserError) continue; throw error; }
      if (now.state !== "unusable" && now.hash === hash) this.agree(space, id, hash);
    }
  }
  /** After the files of a place became others: what is gone or was not agreed to as it is now is switched off, and its address closed. */
  settle(space: UserSpace, placeId: string): void {
    for (const { id } of this.switchedOn(space, placeId)) {
      let on = false;
      try { on = this.#get(space, id).shown.state === "ready"; } catch (error) { if (!(error instanceof UserError)) throw error; }
      if (!on) space.db.run("UPDATE hooks SET enabled = 0, version = version + 1, updated_at = ? WHERE id = ?", now(), id);
    }
  }
  /** Whether the place of a hook from a file is switched off. */
  isOff(space: UserSpace, id: string): boolean { const [placeId, rest] = id.split(":"); return placeId !== undefined && rest !== undefined && this.sources.some((source) => source.isOff?.(space, placeId) === true); }
  /** For a project, a workspace or a plugin that is gone: its hooks, their secrets and what was agreed to. Says whether there was anything. */
  removePlace(space: UserSpace, placeId: string): boolean {
    const gone = space.db.all("SELECT id, body FROM hooks WHERE project_id = ? OR starts_with(id, ?)", placeId, `${placeId}:`);
    for (const { id, body } of gone) if ((JSON.parse(String(body)) as { hasSecret?: boolean }).hasSecret) this.#s.secrets.delete(space.id, this.#secretName(String(id)));
    space.db.transaction(() => {
      space.db.run("DELETE FROM hooks WHERE project_id = ? OR starts_with(id, ?)", placeId, `${placeId}:`);
      new Agreements(space.db).forgetBelow(agreedHook, `${placeId}:`);
    });
    return gone.length > 0;
  }
}

/** The hosts of the addresses that are switched on and that their people may reach, for the network helper. */
export function hookHosts(services: Pick<Services, "accounts" | "mayReach" | "spaces">): string[] {
  const { accounts, mayReach, spaces } = services;
  return [...new Set(accounts.users().filter((user) => !user.disabled).flatMap(({ id }) => spaces.get(id).db
    .all("SELECT id, body FROM hooks WHERE enabled = 1")
    .flatMap(({ id: hookId, body }) => { const { url, action } = JSON.parse(String(body)) as { url?: string; action?: HookDraft["action"] }, address = url ?? (action?.kind === "address" ? action.url : undefined); return address === undefined ? [] : [{ id: hookId, url: address }]; })
    .filter((row) => !hooksOf(services).isOff(spaces.get(id), String(row.id)))
    .flatMap((row) => { const url = URL.parse(String(row.url)); return url && mayReach(id, url.hostname, portOf(url)) ? [`${url.hostname.replace(/\.$/, "")}:${portOf(url)}`] : []; })))];
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, HookStore>();
export function provideHooks({ spaces }: Pick<Services, "spaces">, store: HookStore): void { known.set(spaces, store); }
export function hooksOf({ spaces }: Pick<Services, "spaces">): HookStore {
  const store = known.get(spaces);
  if (!store) throw new Error("This server keeps no hooks.");
  return store;
}
