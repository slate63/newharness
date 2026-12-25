import { purposes } from "@newharness/nethelper";
import type { Device, Params, User } from "@newharness/protocol";
import { type Ability, type FromHolder, type HeldFolder, type HolderCall, type HolderHello, type HolderResult, writeJoinText } from "@newharness/protocol/holder";
import { type KeyPair, keyWords, makeIdentity } from "@newharness/protocol/holder-channel";
import { addressOf } from "../address/address.ts";
import { notFound, UserError } from "../errors.ts";
import { oneLine } from "../notices/texts.ts";
import type { Caller, Services } from "../server/services.ts";
import { type Database, DatabaseError, type Row } from "../storage/database.ts";
import { newId, now } from "../storage/ids.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import type { UserSpaces } from "../users/space.ts";
import { type CallOptions, Calls, HolderError, type Line } from "./calls.ts";
import { Pairing, whyNoComputers } from "./pairing.ts";
import type { HolderStream } from "./streams.ts";

const mostDevices = 20;
const identityName = "holder:identity";
/** How long the removal of a computer waits until the copies there are deleted. */
const clearWithin = 30_000;
type Parts = Pick<Services, "spaces" | "config" | "db" | "secrets" | "network" | "accounts" | "bus" | "logConnection">;
/** What the server remembers of a copy of a folder: the states the computer may have been given, and the conversations of which something lies there. */
export type CopyState = { roots: string[]; conversations: string[] };
/** What is to be deleted of a copy: all of it, or only what belongs to one conversation. */
export type ToClear = "all" | { conversationId: string };
/** `kept`: who may still use it, or null when nobody may. */
export type GoneListener = (deviceId: string, kept: string | null) => void;

export type PersonAt = Extract<FromHolder, { type: "person" }>["at"];

/** A computer that one person may use now. Whether they still may is asked again at every call. */
export type LinkedDevice = {
  readonly id: string; readonly name: string; readonly abilities: Ability[]; readonly online: boolean;
  /** Whether there is a connection at this moment. `online` also counts a short break. */
  readonly connected: boolean;
  /** Whether its person sits there, as the desktop app says. While it has said nothing, and on a runner, nobody does. */
  readonly person: PersonAt;
  /** `ownerId` is who the folder belongs to. A folder stays with the person it was first used for. Fails with a `HolderError`, or with the reason of the signal. */
  call<Call extends HolderCall>(folderId: string, ownerId: string, call: Call, options: CallOptions): Promise<HolderResult<Call["do"]>>;
  /** A stream to the computer. Open it first, name it in a call, and then write. */
  openStream(): HolderStream;
  /** A stream that a result has just named. Take it at once: its number means nothing in the next connection. */
  streamAt(number: number): HolderStream;
};

/** Written in the row of a folder that lies on the computer itself. Nothing of the server lies there, so nothing is ever deleted there. */
type HeldState = { held: true; /** The person removed its entry here. It comes back once the computer has let go of the folder. */ removed?: true };

/** One connection, as far as this file has to know it. */
export type Connection = { /** Says why and ends it. */ refuse(why: "removed", message: string): void; drop(): void };

function stateIn(row: Row): CopyState {
  const { roots = [], conversations = [] } = JSON.parse(String(row.body)) as Partial<CopyState>;
  return { roots, conversations };
}

/** Removes the computers a person added. Works beside a running server, which looks for them at every ping. Gives how many there were. */
export const dropDevices = (db: Database, userId: string): number => db.run("DELETE FROM devices WHERE user_id = ?", userId);

const removedWords = "This computer does not belong to the server any more. Add it again in Settings, Computers.";

/** The computers that people added to this server. */
export class Devices {
  readonly #parts: Parts;
  readonly pairing = new Pairing();
  /** Of each computer that was connected or asked for since the server started. */
  readonly #calls = new Map<string, Calls>();
  readonly #connections = new Map<string, { connection: Connection; line: Line }>();
  /** Copies that are being deleted now, by computer and folder. */
  readonly #clearing = new Map<string, Promise<boolean>>();
  /** Computers that are being removed. Nothing more begins there. */
  readonly #leaving = new Set<string>();
  /** Told when people may not use a computer any more. */
  readonly #gone: GoneListener[] = [];
  /** Told when a command in the background has ended there. */
  readonly #ended = new Set<(deviceId: string, folderId: string, handle: string) => void>();
  /** Told what folders of its own a computer links, after it connected and at every change. */
  readonly #linked: ((deviceId: string, folders: readonly HeldFolder[]) => void)[] = [];
  /** Told when a computer came or went. */
  readonly #moved: ((deviceId: string) => void)[] = [];
  /** Told when a computer has connected. */
  readonly #here: ((deviceId: string) => void)[] = [];
  /** Told when a computer says that something which runs there wanted a host it was not given. */
  readonly #refused: ((deviceId: string, folderId: string, host: string) => void)[] = [];
  /** Why a computer that is there cannot be used, by its id. */
  readonly #problems = new Map<string, string>();
  /** Where the person of a connected computer is, by its id. */
  readonly #people = new Map<string, PersonAt>();
  readonly #personMoved: ((deviceId: string) => void)[] = [];
  #closed = false;
  constructor(parts: Parts) { this.#parts = parts; }

  /** The key of this server, which every computer that joins remembers. */
  identity(): KeyPair {
    const { secrets } = this.#parts;
    const kept = secrets.get(SERVER_OWNER, identityName);
    if (kept !== undefined) return JSON.parse(kept) as KeyPair;
    const made = makeIdentity();
    secrets.set(SERVER_OWNER, identityName, JSON.stringify(made));
    return made;
  }

  #row(id: string): Row | undefined { return this.#parts.db.get("SELECT * FROM devices WHERE id = ?", id); }
  /** One's own, or one that is open to everyone, which a person's desktop never is. Anybody else's is as if it were not there. */
  #usable(userId: string, id: string): Row | undefined { return this.#parts.db.get("SELECT * FROM devices WHERE id = ? AND (user_id = ? OR (shared = 1 AND kind <> 'desktop'))", id, userId); }
  /** Who added it. */
  ownerOf(id: string): string | undefined { const row = this.#row(id); return row && String(row.user_id); }
  #owned(userId: string, id: string): Row | undefined { return this.#parts.db.get("SELECT * FROM devices WHERE id = ? AND user_id = ?", id, userId); }
  #own(userId: string, id: string): Row {
    const row = this.#owned(userId, id);
    if (!row) throw notFound("computer");
    return row;
  }
  #describe(row: Row, userId: string): Device {
    const id = String(row.id);
    return {
      id, name: String(row.name), kind: row.kind as Device["kind"], platform: String(row.platform), appVersion: String(row.app_version), keyWords: keyWords(String(row.public_key)),
      online: this.#calls.get(id)?.online ?? false, lastSeenAt: String(row.last_seen_at), createdAt: String(row.created_at), shared: row.shared === 1, mine: row.user_id === userId,
      abilities: JSON.parse(String(row.abilities)) as Ability[], problem: this.#problems.get(id) ?? "",
    };
  }
  /** Those who can see it are told that something about it is different. */
  #tell(ownerId: string, isShared: boolean): void {
    const { bus } = this.#parts;
    if (isShared) bus.toEveryone({ type: "devices.changed" }); else bus.toUser(ownerId, { type: "devices.changed" });
  }
  #tellOf(id: string): void {
    if (this.#closed) return;
    const row = this.#row(id);
    if (row) this.#tell(String(row.user_id), row.shared === 1);
  }

  list(userId: string): Device[] {
    return this.#parts.db.all("SELECT * FROM devices WHERE user_id = ? OR (shared = 1 AND kind <> 'desktop') ORDER BY created_at, id", userId).map((row) => this.#describe(row, userId));
  }

  #callsOf(id: string): Calls {
    let calls = this.#calls.get(id);
    if (!calls) {
      calls = new Calls({
        name: () => String(this.#row(id)?.name ?? "The computer"), changed: () => { this.#tellOf(id); if (!this.#closed) this.#each(this.#moved, (listener) => listener(id)); },
        // The folder keeps its person: nobody else gets a number for it, whoever asks.
        nextNumber: (folderId, ownerId, seen) => {
          const row = this.#parts.db.get(`INSERT INTO device_folders (device_id, folder_id, user_id, last_n) VALUES (?, ?, ?, ?)
            ON CONFLICT (device_id, folder_id) DO UPDATE SET last_n = GREATEST(device_folders.last_n + 1, excluded.last_n) WHERE device_folders.user_id = excluded.user_id RETURNING last_n`, id, folderId, ownerId, seen + 1);
          return row && Number(row.last_n);
        },
      });
      this.#calls.set(id, calls);
    }
    return calls;
  }
  usable(userId: string, deviceId: string): LinkedDevice | undefined { return this.#found(userId, deviceId, (ownerId) => this.#usable(ownerId, deviceId)); }
  /** Only a computer that this person added, whatever the table says of sharing. The only way to the folders that lie on it. */
  owned(userId: string, deviceId: string): LinkedDevice | undefined { return this.#found(userId, deviceId, (ownerId) => (ownerId === userId ? this.#owned(userId, deviceId) : undefined)); }
  #found(userId: string, deviceId: string, rowFor: (ownerId: string) => Row | undefined): LinkedDevice | undefined {
    const row = this.#leaving.has(deviceId) ? undefined : rowFor(userId);
    if (!row) return undefined;
    const name = String(row.name);
    const calls = this.#callsOf(deviceId);
    const people = this.#people;
    return {
      id: deviceId, name, abilities: JSON.parse(String(row.abilities)) as Ability[],
      get online() { return calls.online; }, get connected() { return calls.isConnected; },
      get person() { return people.get(deviceId) ?? "away"; },
      call: async (folderId, ownerId, call, options) => {
        if (this.#leaving.has(deviceId) || !rowFor(ownerId)) throw new HolderError("unavailable", `${name} cannot be used any more, so this did not run.`);
        return calls.call(folderId, ownerId, call, options);
      },
      openStream: () => calls.openStream(), streamAt: (number) => calls.streamAt(number),
    };
  }

  onGone(listener: GoneListener): void { this.#gone.push(listener); }
  /** Gives what ends the listening. */
  onEnded(listener: (deviceId: string, folderId: string, handle: string) => void): () => void { this.#ended.add(listener); return () => { this.#ended.delete(listener); }; }
  ended(deviceId: string, { folderId, handle }: Extract<FromHolder, { type: "ended" }>): void { for (const listener of this.#ended) listener(deviceId, folderId, handle); }
  onFolders(listener: (deviceId: string, folders: readonly HeldFolder[]) => void): void { this.#linked.push(listener); }
  onMoved(listener: (deviceId: string) => void): void { this.#moved.push(listener); }
  /** The folders of its own that a computer links now. */
  folders(deviceId: string, folders: readonly HeldFolder[]): void { this.#each(this.#linked, (listener) => listener(deviceId, folders)); }
  /** What goes wrong here is no reason to end the connection. */
  #each<Listener>(listeners: readonly Listener[], tell: (listener: Listener) => void): void {
    for (const listener of listeners) try { tell(listener); } catch (error) { this.#parts.config.log(`Folders of a computer: ${String(error)}`); }
  }
  /** Counts until the connection ends. A runner has nobody in front of it, whatever it says. */
  personIs(deviceId: string, at: PersonAt): void {
    if (this.#people.get(deviceId) === at || this.#row(deviceId)?.kind !== "desktop") return;
    this.#people.set(deviceId, at);
    this.#each(this.#personMoved, (listener) => listener(deviceId));
  }
  onPerson(listener: (deviceId: string) => void): void { this.#personMoved.push(listener); }
  onHere(listener: (deviceId: string) => void): void { this.#here.push(listener); }
  onRefused(listener: (deviceId: string, folderId: string, host: string) => void): void { this.#refused.push(listener); }
  #tellGone(deviceId: string, kept: string | null): void {
    for (const listener of this.#gone) try { listener(deviceId, kept); } catch (error) { this.#parts.config.log(`A computer that is gone: ${String(error)}`); }
  }

  /** Connections that commands made there or were refused, for the server's own log. Whose they are is known here, whatever the computer says. */
  log(deviceId: string, { entries }: Extract<FromHolder, { type: "connections" }>): void {
    const row = this.#row(deviceId);
    if (!row) return;
    for (const { folderId, ...entry } of entries) {
      const folder = folderId === null ? undefined : this.#parts.db.get("SELECT user_id FROM device_folders WHERE device_id = ? AND folder_id = ?", deviceId, folderId);
      const at = new Date(entry.at);
      this.#parts.logConnection({
        ...entry, at: Number.isNaN(at.getTime()) || at.getTime() > Date.now() ? now() : at.toISOString(), purpose: purposes.find((each) => each === entry.purpose) ?? "sandbox", user: String((folder ?? row).user_id),
        host: oneLine(entry.host, 300), reason: oneLine(`on ${String(row.name)}${entry.reason ? `: ${entry.reason}` : ""}`, 400),
      });
      if (folder && folderId !== null && !entry.allowed && entry.purpose === "sandbox") for (const listener of this.#refused) listener(deviceId, folderId, entry.host);
    }
  }

  // Folders that lie on the computer.

  #heldState(row: Row): HeldState | undefined { const state = JSON.parse(String(row.body)) as Partial<HeldState>; return state.held ? { held: true, ...(state.removed ? { removed: true } : {}) } : undefined; }
  /** The folders of its own that this computer has linked for the person it belongs to, and whether their entry was removed here. */
  heldRows(deviceId: string): Map<string, { removed: boolean }> {
    return new Map(this.#parts.db.all("SELECT folder_id, body FROM device_folders WHERE device_id = ?", deviceId).flatMap((row) => { const state = this.#heldState(row); return state ? [[String(row.folder_id), { removed: state.removed === true }] as const] : []; }));
  }
  /** False when that id stands for a copy of a folder of the server, or for a folder of somebody else: the computer does not get to say what such a one is. */
  noteHeld(deviceId: string, folderId: string, ownerId: string, removed = false): boolean {
    const { db } = this.#parts;
    const row = db.get("SELECT user_id, body FROM device_folders WHERE device_id = ? AND folder_id = ?", deviceId, folderId);
    if (row && (row.user_id !== ownerId || !this.#heldState(row))) return false;
    db.run(`INSERT INTO device_folders (device_id, folder_id, user_id, body) VALUES (?, ?, ?, ?) ON CONFLICT (device_id, folder_id) DO UPDATE SET body = excluded.body`,
      deviceId, folderId, ownerId, JSON.stringify({ held: true, ...(removed ? { removed: true } : {}) } satisfies HeldState));
    return true;
  }

  // Copies of folders that live on the server.

  /** Undefined when nothing of the folder was ever sent there. */
  copyState(deviceId: string, folderId: string): CopyState | undefined {
    const row = this.#parts.db.get("SELECT body FROM device_folders WHERE device_id = ? AND folder_id = ?", deviceId, folderId);
    return row && stateIn(row);
  }
  /** Written before anything is sent, so that what may lie there is always known. */
  rememberCopy(deviceId: string, folderId: string, ownerId: string, state: CopyState): void {
    this.#parts.db.run(`INSERT INTO device_folders (device_id, folder_id, user_id, body) VALUES (?, ?, ?, ?)
      ON CONFLICT (device_id, folder_id) DO UPDATE SET body = excluded.body WHERE device_folders.user_id = excluded.user_id`, deviceId, folderId, ownerId, JSON.stringify(state));
  }
  /**
   * Deletes a copy, or what belongs to a conversation in it. It is written down first, so a computer that is away is told when it is back, before
   * anything else. Gives whether it is gone now.
   */
  async clearCopies(deviceId: string, folderId: string, what: ToClear): Promise<boolean> {
    if (!this.#noteClear(deviceId, folderId, what)) return true;
    return this.settleClear(deviceId, folderId);
  }
  /** False when there is nothing to delete. */
  #noteClear(deviceId: string, folderId: string, what: ToClear): boolean {
    const { db } = this.#parts;
    const row = db.get("SELECT body, to_clear FROM device_folders WHERE device_id = ? AND folder_id = ?", deviceId, folderId);
    // A folder of the computer itself is nothing the server could delete.
    if (!row || this.#heldState(row)) return false;
    const before = String(row.to_clear);
    if (what !== "all" && !stateIn(row).conversations.includes(what.conversationId)) return before !== "";
    const toClear = what === "all" || before === "all" ? "all" : [...new Set([...before.split(",").filter(Boolean), what.conversationId])].join(",");
    db.run("UPDATE device_folders SET to_clear = ? WHERE device_id = ? AND folder_id = ?", toClear, deviceId, folderId);
    return true;
  }
  /** Waits until nothing is left to delete there. False when the computer is away or could not do it, and it is tried again later. */
  settleClear(deviceId: string, folderId: string): Promise<boolean> {
    const key = `${deviceId} ${folderId}`;
    const running = this.#clearing.get(key);
    // More can have been written down when that one was about to end.
    if (running) return running.then((isGone) => (isGone && this.#owed(deviceId, folderId) ? this.settleClear(deviceId, folderId) : isGone));
    const work = this.#clear(deviceId, folderId).finally(() => { this.#clearing.delete(key); });
    this.#clearing.set(key, work);
    return work;
  }
  #owed(deviceId: string, folderId: string): Row | undefined {
    return this.#parts.db.get("SELECT user_id, body, to_clear FROM device_folders WHERE device_id = ? AND folder_id = ? AND to_clear <> ''", deviceId, folderId);
  }
  /** What is owed at first goes out before this returns, so that at a new connection it comes before all other calls. */
  async #clear(deviceId: string, folderId: string): Promise<boolean> {
    const { db, config } = this.#parts;
    for (let row = this.#owed(deviceId, folderId); row; row = this.#owed(deviceId, folderId)) {
      const calls = this.#calls.get(deviceId);
      if (!calls?.online) return false;
      const ownerId = String(row.user_id);
      const all = row.to_clear === "all";
      const ids: (string | null)[] = all ? [null] : String(row.to_clear).split(",");
      if (all) calls.abandon(folderId);
      // Directly, because it must also work for somebody who may not use the computer any more.
      try { await Promise.all(ids.map((conversationId) => calls.call(folderId, ownerId, { do: "mirror.clear" }, { mode: "auto-run", conversationId }))); } catch (error) {
        if (!(error instanceof HolderError)) throw error;
        if (!["unavailable", "interrupted", "cancelled"].includes(error.problem)) config.log(`A copy could not be deleted on another computer: ${error.problem}`);
        return false;
      }
      if (all) { db.run("DELETE FROM device_folders WHERE device_id = ? AND folder_id = ?", deviceId, folderId); return true; }
      const now = this.#owed(deviceId, folderId);
      if (!now) return true;
      const state = stateIn(now);
      const left = now.to_clear === "all" ? "all" : String(now.to_clear).split(",").filter((id) => !ids.includes(id)).join(",");
      db.run("UPDATE device_folders SET to_clear = ?, body = ? WHERE device_id = ? AND folder_id = ?", left, JSON.stringify({ ...state, conversations: state.conversations.filter((id) => !ids.includes(id)) }), deviceId, folderId);
    }
    return true;
  }
  /** Deletes the copies in these rows, and waits no longer than `ms`. */
  async #clearRows(rows: readonly Row[], ms = clearWithin): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const cleared = Promise.all(rows.map(({ device_id: device, folder_id: folder }) => this.clearCopies(String(device), String(folder), "all").catch((error: unknown) => { this.#parts.config.log(`Copies on another computer: ${String(error)}`); })));
    try { await Promise.race([cleared, new Promise<void>((done) => { timer = setTimeout(done, ms); })]); } finally { clearTimeout(timer); }
  }
  /** Deletes the copies of a workspace on every computer. */
  clearWorkspace(folderId: string): Promise<void> { return this.#clearRows(this.#parts.db.all("SELECT device_id, folder_id FROM device_folders WHERE folder_id = ?", folderId)); }
  /** What a deleted conversation had on other computers. Nobody waits for it. */
  clearConversation(userId: string, conversationId: string): void {
    for (const row of this.#parts.db.all("SELECT device_id, folder_id, body FROM device_folders WHERE user_id = ?", userId)) {
      if (!stateIn(row).conversations.includes(conversationId)) continue;
      void this.clearCopies(String(row.device_id), String(row.folder_id), { conversationId }).catch((error: unknown) => { this.#parts.config.log(`Copies of a deleted conversation: ${String(error)}`); });
    }
  }
  /** For somebody who deletes everything: their copies everywhere, and then the computers they added. */
  async forgetPerson(userId: string): Promise<void> {
    const { db } = this.#parts;
    const own = db.all("SELECT id FROM devices WHERE user_id = ?", userId).map((row) => String(row.id));
    for (const id of own) this.#leaving.add(id);
    try { await this.#clearRows(db.all("SELECT device_id, folder_id FROM device_folders WHERE user_id = ? OR device_id IN (SELECT id FROM devices WHERE user_id = ?)", userId, userId)); }
    finally { for (const id of own) this.#leaving.delete(id); }
    this.dropAll(userId);
  }

  /** What a person runs on another computer to add it. */
  pair({ user, sessionId, origin }: Pick<Caller, "user" | "sessionId" | "origin">, kind: "runner"): { text: string; command: string; address: string; expiresAt: string } {
    const { accounts, config } = this.#parts;
    const problem = this.#whyNot(user);
    if (problem) throw new UserError("refused", problem);
    // Without a safe address it is the one this browser came by, which leads here from at least one other machine, or from this one alone.
    const address = addressOf(this.#parts).origin() ?? origin;
    const { code, expiresAt } = this.pairing.make({ userId: user.id, sessionId, kind, address });
    const text = writeJoinText({ address, key: this.identity().key, code, kind });
    accounts.audit(user.username, "made a command to add a computer");
    // Docker's own list of system calls stops the command sandbox. The image brings the list that lets it start, and nothing else is granted.
    const profile = "newharness-seccomp.json";
    // This is the name of the machine that runs Docker. On Linux, Docker knows it only when it is told.
    const machine = "host.docker.internal", named = new URL(address).hostname === machine ? ` --add-host ${machine}:host-gateway` : "";
    const command = `docker run --rm --entrypoint cat ${config.runnerImage} /app/apps/server/security/seccomp.json > ${profile} && docker run -d --name newharness-runner --restart unless-stopped --security-opt seccomp=${profile}${named} -v newharness-runner:/data -e NH_ROLE=runner -e NH_RUNNER_NAME="$(hostname)" -e NH_JOIN=${text} ${config.runnerImage}`;
    return { text, command, address, expiresAt };
  }
  #whyNot(user: Pick<User, "id" | "role">): string | undefined {
    const { db } = this.#parts;
    return whyNoComputers(this.#parts, user) ?? (Number(db.get("SELECT count(*) AS n FROM devices WHERE user_id = ?", user.id)?.n) >= mostDevices ? `You have ${mostDevices} computers here, which is the most one person can have. Remove one first.` : undefined);
  }
  /** A computer has proved its key and names a code. `wrong` says that it was no code of anybody's. */
  join({ key, kind }: HolderHello, { code, name, platform }: Extract<FromHolder, { type: "join" }>): { id: string; server: string; account: string } | { why: "code" | "not-allowed"; message: string; wrong: boolean } {
    const { accounts, db } = this.#parts;
    const taken = this.pairing.take(code, kind, key);
    const user = taken && accounts.user(taken.userId);
    // The command that drops a second factor runs beside the server and cannot take the code back, but it ends the session.
    if (!taken || !user || user.disabled || !accounts.sessionAlive(taken.sessionId)) {
      return { why: "code", wrong: !taken, message: "This join text is used up or older than 60 minutes. Make a new one in Settings, Computers." };
    }
    const joined = (id: string) => ({ id, server: taken.address.slice(0, 300), account: user.username.slice(0, 200) });
    const known = db.get("SELECT id, user_id FROM devices WHERE public_key = ?", key);
    if (known?.user_id === user.id) return joined(String(known.id));
    const message = taken.usedBy !== undefined ? "This computer was removed. Make a new join text in Settings, Computers."
      : known ? "This computer was added to this server by somebody else. It has to be removed there first." : this.#whyNot(user);
    if (message !== undefined) return { why: "not-allowed", message, wrong: false };
    const id = newId(), at = now(), called = oneLine(name, 60) || "runner";
    db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, '', '[]', ?, ?)", id, user.id, kind, called, key, oneLine(platform, 60), at, at);
    accounts.audit(user.username, "added a computer", `${called}: ${keyWords(key)}`);
    this.#tell(user.id, false);
    return joined(id);
  }

  /** The id of the computer with this key, or nothing when it was never added or was removed. */
  known({ key, kind }: Pick<HolderHello, "key" | "kind">): string | undefined {
    const row = this.#parts.db.get("SELECT id FROM devices WHERE public_key = ? AND kind = ?", key, kind);
    return row && String(row.id);
  }
  exists(id: string): boolean { return this.#row(id) !== undefined; }
  seen(id: string): void { this.#parts.db.run("UPDATE devices SET last_seen_at = ? WHERE id = ?", now(), id); }
  /** A computer of another main version. In words for people, or for the log of a computer that is not known here. */
  tooOld(id: string | undefined): string {
    const name = id === undefined ? undefined : this.#row(id)?.name;
    const words = `${name ?? "This computer"} runs an older version. Update it there, as the guide “Computers” says.`;
    if (id !== undefined && name !== undefined && this.#problems.get(id) !== words) { this.#problems.set(id, words); this.#tellOf(id); }
    return words;
  }

  /** The computer is connected and has said what it is. An older connection of the same computer ends. */
  connected(id: string, { appVersion, platform, abilities }: Extract<FromHolder, { type: "here" }>, line: Line, connection: Connection): Calls {
    this.#parts.db.run("UPDATE devices SET app_version = ?, platform = ?, abilities = ?, last_seen_at = ? WHERE id = ?", oneLine(appVersion, 40), oneLine(platform, 60), JSON.stringify([...new Set(abilities)]), now(), id);
    const before = this.#connections.get(id);
    this.#people.delete(id);
    this.#connections.set(id, { connection, line });
    this.#problems.delete(id);
    const calls = this.#callsOf(id);
    if (before) { calls.disconnected(before.line, false); before.connection.drop(); }
    // What was deleted here while the computer was away goes first.
    calls.connected(line, () => {
      for (const row of this.#parts.db.all("SELECT folder_id FROM device_folders WHERE device_id = ? AND to_clear <> ''", id)) void this.settleClear(id, String(row.folder_id)).catch((error: unknown) => { this.#parts.config.log(`Copies on another computer: ${String(error)}`); });
    });
    for (const listener of this.#here) try { listener(id); } catch (error) { this.#parts.config.log(`A computer that is back: ${String(error)}`); }
    return calls;
  }
  disconnected(id: string, line: Line, isAway: boolean): void {
    if (this.#connections.get(id)?.line !== line) return;
    this.#connections.delete(id);
    this.#people.delete(id);
    // Up to a minute old otherwise. That is good enough while the database is away.
    try { this.seen(id); } catch (error) { if (!(error instanceof DatabaseError)) throw error; }
    this.#calls.get(id)?.disconnected(line, isAway);
  }
  /** The offline mode of the server was switched. */
  sayOffline(on: boolean): void { for (const { line } of this.#connections.values()) line.send({ type: "offline", on }); }
  /** Ends the connections of computers that were removed, by whatever way. */
  lookAgain(): void {
    for (const [id, calls] of [...this.#calls]) {
      if (this.exists(id)) continue;
      this.#calls.delete(id);
      this.#problems.delete(id);
      this.#people.delete(id);
      const open = this.#connections.get(id);
      this.#connections.delete(id);
      open?.connection.refuse("removed", removedWords);
      calls.close();
      this.#tellGone(id, null);
    }
  }

  update({ user }: Pick<Caller, "user">, { id, name, shared }: Params<"devices.update">): Device {
    const { accounts, db } = this.#parts;
    const before = this.#own(user.id, id);
    const wasShared = before.shared === 1, isShared = shared ?? wasShared;
    // Whoever is no administrator any more can still close what they opened.
    if (shared && user.role !== "administrator") throw new UserError("refused", "Only an administrator can open a computer to everyone here.");
    if (shared && before.kind === "desktop") throw new UserError("refused", "This computer holds its owner's own folders, so it cannot be opened to others.");
    const called = name === undefined ? String(before.name) : oneLine(name, 60);
    if (!called) throw new UserError("invalid", "Give the computer a name.");
    db.run("UPDATE devices SET name = ?, shared = ? WHERE id = ?", called, isShared ? 1 : 0, id);
    if (isShared !== wasShared) accounts.audit(user.username, isShared ? "opened a computer to everyone here" : "closed a computer to the others here", called);
    if (wasShared && !isShared) {
      this.#calls.get(id)?.endFor((ownerId) => ownerId !== user.id);
      this.#tellGone(id, user.id);
      void this.#clearRows(db.all("SELECT device_id, folder_id FROM device_folders WHERE device_id = ? AND user_id <> ?", id, user.id));
    }
    this.#tell(user.id, wasShared || isShared);
    if (called !== before.name) this.#each(this.#moved, (listener) => listener(id));
    return this.#describe(this.#own(user.id, id), user.id);
  }
  /** The copies there are deleted first, if it is connected. The computer itself deletes nothing when it learns that it was removed. */
  async remove({ user }: Pick<Caller, "user">, id: string): Promise<void> {
    const { accounts, db } = this.#parts;
    const row = this.#own(user.id, id);
    this.#leaving.add(id);
    try {
      if (this.#connections.has(id)) await this.#clearRows(db.all("SELECT device_id, folder_id FROM device_folders WHERE device_id = ?", id));
      if (!db.run("DELETE FROM devices WHERE id = ? AND user_id = ?", id, user.id)) return;
    } finally { this.#leaving.delete(id); }
    accounts.audit(user.username, "removed a computer", String(row.name));
    this.lookAgain();
    this.#tellGone(id, null);
    this.#tell(user.id, row.shared === 1);
  }
  /** All sessions of a person ended, so whoever is to be kept out must not come back by a computer they added. */
  dropAll(userId: string): void {
    const { accounts, db } = this.#parts;
    this.pairing.forget(userId);
    const wasShared = db.get("SELECT 1 AS one FROM devices WHERE user_id = ? AND shared = 1", userId) !== undefined;
    const ids = db.all("SELECT id FROM devices WHERE user_id = ?", userId).map((row) => String(row.id));
    // Asked of those that are connected, but not waited for: nothing may delay this. They finish what they were asked before they learn that they were removed.
    for (const row of db.all("SELECT device_id, folder_id FROM device_folders WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)", userId)) {
      if (this.#connections.has(String(row.device_id))) void this.clearCopies(String(row.device_id), String(row.folder_id), "all").catch(() => undefined);
    }
    const count = dropDevices(db, userId);
    if (!count) return;
    accounts.audit(accounts.user(userId)?.username ?? userId, "computers removed with all sessions", String(count));
    this.lookAgain();
    for (const id of ids) this.#tellGone(id, null);
    this.#tell(userId, wasShared);
  }
  close(): void {
    this.#closed = true;
    for (const { connection } of this.#connections.values()) connection.drop();
    this.#connections.clear();
    for (const calls of this.#calls.values()) calls.close();
    this.#calls.clear();
  }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, Devices>();
export function provideDevices(services: Services): Devices {
  const devices = new Devices(services);
  known.set(services.spaces, devices);
  return devices;
}
/** The computers of this server. */
export function devicesOf({ spaces }: Pick<Services, "spaces">): Devices {
  const devices = known.get(spaces);
  if (!devices) throw new Error("This server was built without other computers.");
  return devices;
}
