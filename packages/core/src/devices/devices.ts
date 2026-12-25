import type { Device, Params, User } from "@newharness/protocol";
import { type Ability, type FromHolder, type HolderCall, type HolderHello, type HolderResult, writeJoinText } from "@newharness/protocol/holder";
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
type Parts = Pick<Services, "spaces" | "config" | "db" | "secrets" | "network" | "accounts" | "bus">;

/** A computer that one person may use now. Whether they still may is asked again at every call. */
export type LinkedDevice = {
  readonly id: string; readonly name: string; readonly abilities: Ability[]; readonly online: boolean;
  /** `ownerId` is who the folder belongs to. A folder stays with the person it was first used for. Fails with a `HolderError`, or with the reason of the signal. */
  call<Call extends HolderCall>(folderId: string, ownerId: string, call: Call, options: CallOptions): Promise<HolderResult<Call["do"]>>;
  /** A stream to the computer. Open it first, name it in a call, and then write. */
  openStream(): HolderStream;
  /** A stream that a result has just named. Take it at once: its number means nothing in the next connection. */
  streamAt(number: number): HolderStream;
};

/** One connection, as far as this file has to know it. */
export type Connection = { /** Says why and ends it. */ refuse(why: "removed", message: string): void; drop(): void };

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
  /** Why a computer that is there cannot be used, by its id. */
  readonly #problems = new Map<string, string>();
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
  /** One's own, or one that is open to everyone. Anybody else's is as if it were not there. */
  #usable(userId: string, id: string): Row | undefined { return this.#parts.db.get("SELECT * FROM devices WHERE id = ? AND (user_id = ? OR shared = 1)", id, userId); }
  #own(userId: string, id: string): Row {
    const row = this.#parts.db.get("SELECT * FROM devices WHERE id = ? AND user_id = ?", id, userId);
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
    return this.#parts.db.all("SELECT * FROM devices WHERE user_id = ? OR shared = 1 ORDER BY created_at, id", userId).map((row) => this.#describe(row, userId));
  }

  #callsOf(id: string): Calls {
    let calls = this.#calls.get(id);
    if (!calls) {
      calls = new Calls({
        name: () => String(this.#row(id)?.name ?? "The computer"), changed: () => { this.#tellOf(id); },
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
  usable(userId: string, deviceId: string): LinkedDevice | undefined {
    const row = this.#usable(userId, deviceId);
    if (!row) return undefined;
    const name = String(row.name);
    const calls = this.#callsOf(deviceId);
    return {
      id: deviceId, name, abilities: JSON.parse(String(row.abilities)) as Ability[],
      get online() { return calls.online; },
      call: async (folderId, ownerId, call, options) => {
        if (!this.#usable(ownerId, deviceId)) throw new HolderError("unavailable", `${name} cannot be used any more, so this did not run.`);
        return calls.call(folderId, ownerId, call, options);
      },
      openStream: () => calls.openStream(), streamAt: (number) => calls.streamAt(number),
    };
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
    const command = `docker run --rm --entrypoint cat ${config.runnerImage} /app/apps/server/security/seccomp.json > ${profile} && docker run -d --name newharness-runner --restart unless-stopped --security-opt seccomp=${profile} -v newharness-runner:/data -e NH_ROLE=runner -e NH_JOIN=${text} ${config.runnerImage}`;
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
    const words = `${name ?? "This computer"} runs an older version. Pull the new image there and start it again.`;
    if (id !== undefined && name !== undefined && this.#problems.get(id) !== words) { this.#problems.set(id, words); this.#tellOf(id); }
    return words;
  }

  /** The computer is connected and has said what it is. An older connection of the same computer ends. */
  connected(id: string, { appVersion, platform, abilities }: Extract<FromHolder, { type: "here" }>, line: Line, connection: Connection): Calls {
    this.#parts.db.run("UPDATE devices SET app_version = ?, platform = ?, abilities = ?, last_seen_at = ? WHERE id = ?", oneLine(appVersion, 40), oneLine(platform, 60), JSON.stringify([...new Set(abilities)]), now(), id);
    const before = this.#connections.get(id);
    this.#connections.set(id, { connection, line });
    this.#problems.delete(id);
    const calls = this.#callsOf(id);
    if (before) { calls.disconnected(before.line, false); before.connection.drop(); }
    calls.connected(line);
    return calls;
  }
  disconnected(id: string, line: Line, isAway: boolean): void {
    if (this.#connections.get(id)?.line !== line) return;
    this.#connections.delete(id);
    // Up to a minute old otherwise. That is good enough while the database is away.
    try { this.seen(id); } catch (error) { if (!(error instanceof DatabaseError)) throw error; }
    this.#calls.get(id)?.disconnected(line, isAway);
  }
  /** Ends the connections of computers that were removed, by whatever way. */
  lookAgain(): void {
    for (const [id, calls] of [...this.#calls]) {
      if (this.exists(id)) continue;
      this.#calls.delete(id);
      this.#problems.delete(id);
      const open = this.#connections.get(id);
      this.#connections.delete(id);
      open?.connection.refuse("removed", removedWords);
      calls.close();
    }
  }

  update({ user }: Pick<Caller, "user">, { id, name, shared }: Params<"devices.update">): Device {
    const { accounts, db } = this.#parts;
    const before = this.#own(user.id, id);
    const wasShared = before.shared === 1, isShared = shared ?? wasShared;
    // Whoever is no administrator any more can still close what they opened.
    if (shared && user.role !== "administrator") throw new UserError("refused", "Only an administrator can open a computer to everyone here.");
    const called = name === undefined ? String(before.name) : oneLine(name, 60);
    if (!called) throw new UserError("invalid", "Give the computer a name.");
    db.run("UPDATE devices SET name = ?, shared = ? WHERE id = ?", called, isShared ? 1 : 0, id);
    if (isShared !== wasShared) accounts.audit(user.username, isShared ? "opened a computer to everyone here" : "closed a computer to the others here", called);
    if (wasShared && !isShared) this.#calls.get(id)?.endFor((ownerId) => ownerId !== user.id);
    this.#tell(user.id, wasShared || isShared);
    return this.#describe(this.#own(user.id, id), user.id);
  }
  remove({ user }: Pick<Caller, "user">, id: string): void {
    const { accounts, db } = this.#parts;
    const row = this.#own(user.id, id);
    db.run("DELETE FROM devices WHERE id = ?", id);
    accounts.audit(user.username, "removed a computer", String(row.name));
    this.lookAgain();
    this.#tell(user.id, row.shared === 1);
  }
  /** All sessions of a person ended, so whoever is to be kept out must not come back by a computer they added. */
  dropAll(userId: string): void {
    const { accounts, db } = this.#parts;
    this.pairing.forget(userId);
    const wasShared = db.get("SELECT 1 AS one FROM devices WHERE user_id = ? AND shared = 1", userId) !== undefined;
    const count = dropDevices(db, userId);
    if (!count) return;
    accounts.audit(accounts.user(userId)?.username ?? userId, "computers removed with all sessions", String(count));
    this.lookAgain();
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
