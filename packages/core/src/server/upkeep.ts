import { rmSync } from "node:fs";
import { type FileHandle, lstat, realpath } from "node:fs/promises";
import type { Fetch } from "@newharness/runtime";
import type { UpdateState } from "@newharness/protocol";
import { longestPath, namesIn, openOwnFolder, placeOf } from "../archive/walk.ts";
import { UserError } from "../errors.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { Checkpoints } from "../workspace/checkpoints.ts";
import { isOldKind, oldStore } from "./checkpoints.ts";
import type { Services } from "./services.ts";

const day = 86_400_000;

/** Forgets the states of workspaces that are over 30 days old, and removes the contents that nothing else needs. */
export async function forgetOldCheckpoints(s: Services, before = Date.now() - 30 * day): Promise<number> {
  let count = 0;
  const failed = (error: unknown) => s.config.log(`Old checkpoints: ${error instanceof Error ? error.message : String(error)}`);
  for (const user of s.accounts.users()) {
    const space = s.spaces.get(user.id);
    let forgotten = 0;
    for (const { db } of [space, ...space.incognitoConversations().map(({ id }) => space.storeFor(id))]) {
      const old = Map.groupBy(db.all("SELECT event_id, conversation_id, snapshot FROM checkpoints WHERE at < ?", new Date(before).toISOString()), (row) => String(row.conversation_id));
      for (const [conversationId, rows] of old) {
        // A conversation at work is left for the next round.
        if (s.engine.isRunning(conversationId)) continue;
        try {
          const [older, own] = [rows.filter((row) => isOldKind(String(row.snapshot))), rows.filter((row) => !isOldKind(String(row.snapshot)))];
          const gone = older.length ? await forgetOldKind(s, space, conversationId, older.map((row) => String(row.snapshot)), new Date(before).toISOString()) : false;
          for (const row of [...own, ...(gone ? older : [])]) forgotten += db.run("DELETE FROM checkpoints WHERE event_id = ?", row.event_id as string);
        } catch (error) { failed(error); }
      }
    }
    count += forgotten;
    if (forgotten) try { await snapshotsOf(s).clean(space); } catch (error) { failed(error); }
  }
  return count;
}
/** False when git is needed for it and cannot run. Then the next round tries again. */
async function forgetOldKind(s: Services, space: UserSpace, conversationId: string, snapshots: string[], before: string): Promise<boolean> {
  const { workspaceId } = space.conversation(conversationId);
  const store = oldStore(space, conversationId);
  const isNeeded = space.storeFor(conversationId).db.all("SELECT snapshot FROM checkpoints WHERE conversation_id = ? AND at >= ?", conversationId, before).some((row) => isOldKind(String(row.snapshot)));
  // Nothing can be put back into a workspace that is gone. And once the last one is old, the whole store goes, for which no git is needed.
  if (!isNeeded || !workspaceId || !s.workspaceExists(space, workspaceId)) { rmSync(store, { recursive: true, force: true }); return true; }
  if (!s.sandbox().available) return false;
  await new Checkpoints(s.workspaceManager.folder(space, workspaceId), store).forget(snapshots);
  return true;
}

/**
 * What the files under a folder of the server's own take. `whole` is false when some of it could not be read. A command may be changing
 * the folder meanwhile, so every step is opened from its opened parent and no link is followed. With `once`, a file with several names counts once.
 */
export async function folderBytes(folder: string, { once = false } = {}): Promise<{ bytes: number; whole: boolean }> {
  let bytes = 0;
  let whole = true;
  const counted = new Set<string>();
  // One folder that cannot be read, or that goes away meanwhile, leaves out only itself.
  const leftOut = (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") whole = false; return undefined; };
  /** The folders above the present entry, with the names in them that are still to come. */
  const above: { opened: FileHandle; length: number; names: Iterator<Buffer> }[] = [];
  const enter = async (path: string | Buffer, length: number) => {
    const opened = await openOwnFolder(path);
    try { above.push({ opened, length, names: (await namesIn(opened)).values() }); } catch (error) { await opened.close(); throw error; }
  };
  try {
    await realpath(folder).then((path) => enter(path, 0)).catch(leftOut);
    for (let level = above.at(-1); level; level = above.at(-1)) {
      const next = level.names.next();
      if (next.done) { above.pop(); await level.opened.close(); continue; }
      const path = Buffer.concat([Buffer.from(`${await placeOf(level.opened)}/`), next.value]);
      const stat = await lstat(path).catch(leftOut);
      if (stat?.isFile()) {
        const id = `${stat.dev}:${stat.ino}`;
        if (once && stat.nlink > 1) { if (counted.has(id)) continue; counted.add(id); }
        bytes += stat.size;
      } else if (stat?.isDirectory()) {
        // Each folder above is held open, and a command can nest them without end.
        const length = level.length + next.value.length + 1;
        if (length > longestPath) whole = false;
        else await enter(path, length).catch(leftOut);
      }
    }
  } finally { await Promise.all(above.map(({ opened }) => opened.close())); }
  return { bytes, whole };
}

/** How much disk each person takes, and the limit on it. Counting is slow, so a count is kept for a minute. */
export class DiskUse {
  readonly #folders: ((userId: string) => string[])[];
  readonly #most: () => number;
  readonly #known = new Map<string, { at: number; bytes: Promise<number>; /** Stored since the count began. */ added: number }>();
  readonly #last = new Map<string, number>();
  readonly #reserved = new Map<string, number>();
  readonly #tableBytes: (userId: string) => number;
  constructor(folders: (userId: string) => string[], most: () => number, tableBytes: (userId: string) => number = () => 0) { this.#folders = [folders]; this.#most = most; this.#tableBytes = tableBytes; }

  /** More folders that count as a person's, such as what a feature keeps for them outside their own folder. */
  also(folders: (userId: string) => string[]): void { this.#folders.push(folders); }

  bytes(userId: string, freshMs = 60_000): Promise<number> {
    const known = this.#known.get(userId);
    if (known && Date.now() - known.at < freshMs) return known.bytes;
    const bytes = Promise.all(this.#folders.flatMap((folders) => folders(userId)).map((folder) => folderBytes(folder))).then((sizes) => {
      const counted = sizes.reduce((sum, size) => sum + size.bytes, this.#tableBytes(userId));
      // Hiding a folder from the count does not make room.
      const total = sizes.every((size) => size.whole) ? counted : Math.max(counted, this.#last.get(userId) ?? 0);
      this.#last.set(userId, total);
      return total;
    });
    this.#known.set(userId, { at: Date.now(), bytes, added: 0 });
    return bytes;
  }
  forget(userId: string): void { this.#known.delete(userId); this.#last.delete(userId); }
  /**
   * Refuses anything that would store more for a person who is at their limit.
   * What is accepted is reserved until the returned function is called, once it is on disk or has failed.
   */
  async ensureRoom(userId: string, adding = 0, freshMs = 10_000): Promise<() => void> {
    const reserved = () => this.#reserved.get(userId) ?? 0;
    const total = (counted: number) => counted + (this.#known.get(userId)?.added ?? 0) + reserved() + adding;
    let used = total(await this.bytes(userId, freshMs));
    // Before refusing, look again: something may have been deleted since.
    if (used > this.#most()) used = total(await this.bytes(userId, 0));
    // The sum is taken again without waiting, so uploads that arrive together cannot all take the same room.
    used = Math.max(used, total(this.#last.get(userId) ?? 0));
    if (used <= this.#most()) {
      this.#reserved.set(userId, reserved() + adding);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        this.#reserved.set(userId, reserved() - adding);
        const known = this.#known.get(userId);
        if (known) known.added += adding;
      };
    }
    used -= adding;
    throw new UserError("refused", `Your data takes ${(used / 1e9).toFixed(1)} GB of the ${(this.#most() / 1e9).toFixed(0)} GB you may use on this server. Delete a workspace or some conversations first.`);
  }
}

const parts = (version: string) => version.replace(/^v/, "").split(/[-+]/)[0]?.split(".").map(Number) ?? [];
export function isNewer(candidate: string, current: string): boolean {
  const [a, b] = [parts(candidate), parts(current)];
  for (let index = 0; index < 3; index++) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0);
  // The same three numbers: a release is newer than its own pre-releases.
  return !candidate.includes("-") && current.includes("-");
}

/** Reads one small file that names the newest version. It sends nothing but this server's own version. */
export class UpdateCheck {
  #state: UpdateState;
  readonly #url: string | null;
  readonly #fetch: Fetch;
  constructor(url: string | null, version: string, fetch: Fetch) {
    this.#url = url;
    this.#fetch = fetch;
    this.#state = { configured: url !== null, current: version, latest: null, newer: false, notes: "", checkedAt: null, problem: "" };
  }
  get state(): UpdateState { return this.#state; }
  get host(): string[] { if (!this.#url) return []; const { hostname, port, protocol } = new URL(this.#url); return [`${hostname}:${port || (protocol === "http:" ? 80 : 443)}`]; }
  async check(): Promise<UpdateState> {
    if (!this.#url) return this.#state;
    const checkedAt = new Date().toISOString();
    try {
      const response = await this.#fetch(this.#url, { headers: { accept: "application/json", "user-agent": `newharness/${this.#state.current}` }, signal: AbortSignal.timeout(20_000) });
      const text = (await response.text()).slice(0, 10_000);
      if (!response.ok) throw new Error(`the version file's host answered ${response.status}`);
      const file = JSON.parse(text) as { version?: unknown; notes?: unknown };
      if (typeof file.version !== "string" || !/^v?\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(file.version)) throw new Error("the version file could not be read");
      this.#state = { ...this.#state, latest: file.version, newer: isNewer(file.version, this.#state.current), notes: typeof file.notes === "string" ? file.notes.slice(0, 2000) : "", checkedAt, problem: "" };
    } catch (error) {
      this.#state = { ...this.#state, checkedAt, problem: `The check did not work: ${error instanceof Error ? error.message : String(error)}` };
    }
    return this.#state;
  }
}

/** Lines the server writes itself, with nothing in them that came from a person or another program. */
const ownLines = /^(Listening on port \d+|Command sandbox: ready|Database: ready \((?:embedded|external|internal)\))$/;
/** Keeps when, where and what kind of error. The message itself may quote names, addresses or keys, so it is left out. */
export function plainLine(line: string): string {
  const [, at = "", text = ""] = /^(\S+) ([\s\S]*)$/.exec(line) ?? [];
  if (ownLines.test(text)) return `${at} ${text}`;
  const about = /^(Request [A-Z]+ \/(?:api\/)?[a-z-]*|[a-z]+\.[A-Za-z]+(?=:)|Tool [a-z_]+|Old checkpoints|Checkpoint|Model check|Command sandbox)/.exec(text)?.[1] ?? "Other";
  const kind = /\b([A-Z]\w*Error|Error)\b/.exec(text)?.[1] ?? "";
  const frames = [...text.matchAll(/^\s+at .*?((?:packages|apps|node_modules|node:)[\w@./:+-]*:\d+:\d+)\)?$/gm)].map((match) => match[1]);
  return [`${at} ${about}`, kind, frames.slice(0, 12).join(" < ")].filter(Boolean).join(" | ");
}
/** What an administrator can read, and choose to share, when something is wrong. No names, messages, addresses or keys. */
export function diagnostics(s: Services, lines: readonly string[]): string {
  const sandbox = s.sandbox();
  const settings = s.settings();
  const problems = s.connections.list("server").map((connection) => ({ kind: connection.kind, scope: connection.scope, enabled: connection.enabled, models: connection.models.length, hasProblem: connection.problem !== null }));
  return JSON.stringify({
    madeAt: new Date().toISOString(), version: s.config.version, node: process.version, platform: `${process.platform} ${process.arch}`, uptimeSeconds: Math.round(process.uptime()), memory: process.memoryUsage(),
    sandbox: { available: sandbox.available }, accounts: s.accounts.users().length, connections: problems,
    settings: { offline: settings.offline, requireSecondFactor: settings.requireSecondFactor, updateCheck: settings.updateCheck, limits: settings.limits, allowedPrivate: settings.allowedPrivate.length, hostList: settings.hostList.length },
    log: lines.map(plainLine),
  }, null, 2);
}
