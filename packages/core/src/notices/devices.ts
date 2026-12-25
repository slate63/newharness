import { randomInt } from "node:crypto";
import { hostMatches } from "@newharness/nethelper";
import { type NoticeDevice, type NoticeHost, NoticeKind, NoticeText, type Params, type QuietHours } from "@newharness/protocol";
import { isPrivateHost } from "../address/reach.ts";
import { notFound, UserError } from "../errors.ts";
import { hostPort } from "../models/connections.ts";
import type { Caller, Services } from "../server/services.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, sha256 } from "../storage/ids.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";
import { checkHeader, isHeaderValue } from "../web/headers.ts";
import type { Sent } from "./channel.ts";
import type { Waiting } from "./deliver.ts";
import { encryptPush } from "./push-crypto.ts";
import { oneLine } from "./texts.ts";

type New = Params<"notices.addDevice">;
type Change = Omit<Params<"notices.updateDevice">, "id">;
type NoticeServer = { push: boolean; hosts: NoticeHost[] };
/** What a row keeps as JSON. `address` is `host:port`. */
type Body = { origin: string; kinds: NoticeKind[]; text: NoticeText; quiet: QuietHours | null; address: string };

export type DeviceRow = {
  id: string; userId: string; /** Only of a browser, which goes with it. */ sessionId: string | null; kind: NoticeDevice["kind"]; name: string;
  /** The address of this server in the browser that added it, for the link. */
  origin: string;
  kinds: NoticeKind[]; text: NoticeText; quiet: QuietHours | null; paused: "failures" | "sessions-ended" | null; failures: number;
  /** From the secret store. */
  secret: { url?: string; topic?: string; token?: string; header?: { name: string; value: string }; endpoint?: string; p256dh?: string; auth?: string; account?: string };
};

const mostDevices = 10, mostHosts = 20, mostFailures = 5;
const row = "notices";
const pausedWords = "Paused because all sessions were ended. Press Test to go on.";
/** The services that carry push messages to Chrome, Firefox, Safari and Edge. */
const pushServices = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "*.push.apple.com", "*.notify.windows.com"];

/** What the administrator allows notifications to use. */
export const noticeServer = (db: Database): NoticeServer => ({ push: false, hosts: [], ...readServerValue<Partial<NoticeServer>>(db, row, {}) });
/** Every host that the way out for notifications opens. */
export const noticeHosts = (db: Database): string[] => { const { push, hosts } = noticeServer(db); return [...(push ? pushServices : []), ...hosts.map(({ host }) => host)]; };
/** Those among them that may be at a private address. */
export const homeHosts = (db: Database): string[] => noticeServer(db).hosts.filter(({ home }) => home).map(({ host }) => host);

/** `host:port`, with the usual port when none is named. A name with its final dot is the same name. */
export function placeOf(address: URL): string {
  const url = new URL(address);
  url.hostname = url.hostname.replace(/\.$/, "");
  return hostPort(url);
}
/** One host with one port, as an administrator types it. */
function hostEntry(typed: string): string {
  const [, scheme = "https://", rest = ""] = /^(https?:\/\/)?(.*?)\/?$/is.exec(typed.trim()) ?? [];
  // An IPv6 address without a port is often written without its brackets.
  const address = `${scheme}${/^[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*$/i.test(rest) ? `[${rest}]` : rest}`;
  if (!rest || /[\s*@/?#\\]/.test(rest) || !URL.canParse(address) || new URL(address).port === "0") throw new UserError("invalid", `"${typed}" cannot be allowed for notifications. Name one host, with its port if it has one, such as 192.168.1.20:8090.`);
  return placeOf(new URL(address));
}
function checkHome({ host, home }: NoticeHost): void {
  if (!home && isPrivateHost(new URL(`http://${host}`).hostname)) throw new UserError("refused", `${host} is a private address. Tick "This is in my home network" to let the server reach it.`);
}
/** Replaces what notifications may use. The network helper has to be told afterwards. */
export function saveNoticeServer(db: Database, { push, hosts }: NoticeServer): NoticeServer {
  const next = { push, hosts: [...new Map(hosts.map(({ host, home }) => { const place = hostEntry(host); return [place, { host: place, home }]; })).values()] };
  next.hosts.forEach(checkHome);
  writeServerValue(db, row, next);
  return next;
}

/** After all sessions of a person ended at once: whoever is to be kept out could have added a device. A browser goes with its own session. */
export function pauseAll(db: Database, userId: string): void {
  db.transaction(() => {
    db.run("UPDATE notice_devices SET paused = 'sessions-ended' WHERE user_id = ? AND kind <> 'push'", userId);
    db.run("DELETE FROM notice_waiting WHERE device_id IN (SELECT id FROM notice_devices WHERE user_id = ? AND kind <> 'push')", userId);
  });
}

/** Whether a device would come to say more than it does. */
export const saysMore = (next: NoticeText | undefined, before: NoticeText): boolean => next !== undefined && NoticeText.options.indexOf(next) > NoticeText.options.indexOf(before);
const secretName = (id: string): string => `notice-${id}`;
const signs = "abcdefghijklmnopqrstuvwxyz0123456789";
/** Whoever knows a topic can read what is sent to it, so nobody can guess one. */
const newTopic = (): string => Array.from({ length: 24 }, () => signs[randomInt(signs.length)]).join("");
function plainName(name: string): string {
  const plain = oneLine(name, 100);
  if (!plain) throw new UserError("invalid", "Give this device a name.");
  return plain;
}
function readAddress(text: string): URL {
  if (!/^https?:\/\//i.test(text.trim()) || !URL.canParse(text)) throw new UserError("invalid", "That address is not valid. It begins with http:// or https://, such as https://ntfy.sh.");
  const url = new URL(text);
  if (url.username || url.password) throw new UserError("invalid", "Leave the user name and password out of the address.");
  url.hash = "";
  return url;
}
function knowsZone(timeZone: string): boolean { try { new Intl.DateTimeFormat("en-US", { timeZone }); return true; } catch { return false; } }

/** Where people are told when no page of theirs is open. Each device belongs to one person, and each question names the person. */
export class NoticeDevices {
  readonly #s: Pick<Services, "db" | "secrets" | "accounts" | "bus" | "connectors">;
  constructor(services: Pick<Services, "db" | "secrets" | "accounts" | "bus" | "connectors">) { this.#s = services; }

  /** Each with the role of its owner, because only an administrator is told about the server. */
  #rows(where: string, ...values: string[]): Row[] {
    return this.#s.db.all(`SELECT d.*, u.role FROM notice_devices d JOIN users u ON u.id = d.user_id WHERE ${where} ORDER BY d.created_at, d.id`, ...values);
  }
  #body(stored: Row): Body {
    const body = JSON.parse(String(stored.body)) as Body;
    return { ...body, kinds: body.kinds.filter((kind) => kind !== "server" || stored.role === "administrator") };
  }
  #describe(stored: Row, sessionId: string): NoticeDevice {
    const { kinds, text, quiet, address } = this.#body(stored);
    const kind = stored.kind as NoticeDevice["kind"];
    return {
      id: String(stored.id), kind, name: String(stored.name), here: kind === "push" && stored.session_id === sessionId, kinds, text, quiet, address, paused: stored.paused !== null,
      lastOkAt: stored.last_ok_at === null ? null : new Date(Number(stored.last_ok_at)).toISOString(), problem: stored.paused === "sessions-ended" ? pausedWords : String(stored.problem),
    };
  }
  #full(stored: Row): DeviceRow {
    const [id, userId] = [String(stored.id), String(stored.user_id)];
    const { origin, kinds, text, quiet } = this.#body(stored);
    return {
      id, userId, sessionId: stored.session_id === null ? null : String(stored.session_id), kind: stored.kind as DeviceRow["kind"], name: String(stored.name), origin, kinds, text, quiet,
      paused: stored.paused as DeviceRow["paused"], failures: Number(stored.failures), secret: JSON.parse(this.#s.secrets.get(userId, secretName(id)) ?? "{}") as DeviceRow["secret"],
    };
  }
  #own(userId: string, id: string): Row {
    const [found] = this.#rows("d.id = ? AND d.user_id = ?", id, userId);
    if (!found) throw notFound("device");
    return found;
  }
  #changed(userId: string): void { this.#s.bus.toUser(userId, { type: "notices.devices-changed" }); }
  #audit(userId: string, action: string, kind: string, address: string): void { this.#s.accounts.audit(this.#s.accounts.user(userId)?.username ?? "", action, `${kind}, ${address}`); }

  /** What a person sees of their devices. `sessionId` tells which one is the browser that asks. */
  list(userId: string, sessionId: string): NoticeDevice[] { return this.#rows("d.user_id = ?", userId).map((stored) => this.#describe(stored, sessionId)); }
  /** With its secrets, for sending. */
  row(id: string): DeviceRow | undefined { return this.#rows("d.id = ?", id).map((stored) => this.#full(stored))[0]; }
  /** The same, only when it is this person's. */
  own(userId: string, id: string): DeviceRow { return this.#full(this.#own(userId, id)); }
  of(userId: string): DeviceRow[] { return this.#rows("d.user_id = ?", userId).map((stored) => this.#full(stored)); }
  ofKind(kind: DeviceRow["kind"]): DeviceRow[] { return this.#rows("d.kind = ?", kind).map((stored) => this.#full(stored)); }

  /** What of a new device is secret, and where it leads. A mail account leads to its own server for outgoing mail, which is no host for notifications. */
  #read(input: New, userId: string): { secret: DeviceRow["secret"] } & ({ url: URL } | { place: string }) {
    switch (input.kind) {
      case "push": {
        const url = readAddress(input.endpoint);
        // Refuses keys that nothing can be encrypted with.
        encryptPush("", input);
        return { secret: { endpoint: input.endpoint, p256dh: input.p256dh, auth: input.auth }, url };
      }
      case "ntfy": {
        const url = readAddress(input.url), token = input.token?.trim();
        if (url.pathname !== "/" || url.search) throw new UserError("invalid", "Enter the address of the ntfy server alone, without the topic, such as https://ntfy.sh.");
        if (token && !isHeaderValue(token)) throw new UserError("invalid", "The token has a line break or a character that tokens cannot have. Copy it again, in one piece.");
        return { secret: { url: url.href, topic: input.topic ?? newTopic(), ...(token ? { token } : {}) }, url };
      }
      case "webhook": {
        const url = readAddress(input.url), { header } = input;
        if (header) checkHeader(header.name, header.value);
        return { secret: { url: url.href, ...(header ? { header: { name: header.name, value: header.value.trim() } } : {}) }, url };
      }
      case "email": {
        // Refuses an account of somebody else, and one that is gone, switched off or not agreed to, with the words of the account itself.
        const { transport: { mail } } = this.#s.connectors.account(userId, input.account);
        if (!mail?.smtp) throw new UserError("unavailable", "This account cannot send mail.");
        return { secret: { account: input.account }, place: mail.smtp };
      }
    }
  }
  /** Refuses a device that leads where notifications may not go. Gives the settings to save when an administrator allows the host with it. */
  #allowed(input: New, url: URL, administrator: boolean): NoticeServer | undefined {
    const now = noticeServer(this.#s.db), place = placeOf(url);
    if (input.kind === "push") {
      if (!now.push) throw new UserError("refused", "The administrator has not switched this on.");
      if (url.protocol !== "https:" || url.port || !pushServices.some((entry) => hostMatches(entry, url.hostname, 443))) throw new UserError("refused", "This server does not know the push service of this browser.");
      return undefined;
    }
    const allow = "allow" in input ? input.allow : undefined;
    if (allow && !administrator) throw new UserError("refused", "Only an administrator can allow a host for notifications.");
    const listed = now.hosts.find(({ host }) => host === place);
    if (!allow) {
      if (listed) return undefined;
      if (administrator) throw new UserError("refused", `${place} is not on the list for notifications. Tick "Allow this server to send notifications to ${place}" to add it.`);
      throw new UserError("refused", `${place} is not on the administrator's list for notifications. Ask them to add it.`);
    }
    const entry = { host: place, home: allow.home || listed?.home === true };
    checkHome(entry);
    if (!listed && now.hosts.length >= mostHosts) throw new UserError("invalid", "The list of hosts for notifications is full. Remove one you no longer need first.");
    return { ...now, hosts: [...now.hosts.filter((each) => each !== listed), entry] };
  }

  /** Everything is checked before anything is written. When it allowed a host, the network helper has to be told afterwards. */
  async add({ user, sessionId, origin }: Pick<Caller, "user" | "sessionId" | "origin">, input: New): Promise<{ device: NoticeDevice; topic: string | null }> {
    const { db, secrets, accounts } = this.#s;
    const administrator = user.role === "administrator", isPush = input.kind === "push";
    const name = plainName(input.name);
    const read = this.#read(input, user.id), { secret } = read;
    const server = "url" in read ? this.#allowed(input, read.url, administrator) : undefined;
    const endpoint = isPush ? sha256(input.endpoint) : null, address = "url" in read ? placeOf(read.url) : read.place;
    // A push address is one browser. It goes to whoever switched push on there last.
    const [before] = endpoint === null ? [] : this.#rows("d.endpoint = ?", endpoint);
    // The page repairs it by itself when the browser changed its push address. All that was chosen for the device stays.
    const [same] = isPush ? this.#rows("d.user_id = ? AND d.session_id = ? AND d.kind = 'push'", user.id, sessionId) : [];
    if (same) { this.#readdress(same, before, secret, endpoint ?? "", address); return { device: this.#describe(this.#own(user.id, String(same.id)), sessionId), topic: null }; }
    if (this.#rows("d.user_id = ?", user.id).filter(({ id }) => id !== before?.id).length >= mostDevices) throw new UserError("conflict", "10 devices is the most. Remove one first.");

    const id = newId();
    const body: Body = { origin, kinds: NoticeKind.options.filter((kind) => kind !== "server" || administrator), text: input.text ?? "nothing", quiet: null, address };
    secrets.set(user.id, secretName(id), JSON.stringify(secret));
    try {
      db.transaction(() => {
        if (before) this.#remove(before);
        if (server) saveNoticeServer(db, server);
        db.run("INSERT INTO notice_devices (id, user_id, session_id, kind, name, endpoint, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, user.id, isPush ? sessionId : null, input.kind, name, endpoint, JSON.stringify(body), Date.now());
        if (server) accounts.audit(user.username, "allowed a host for notifications", `${address}${server.hosts.at(-1)?.home ? ", home network" : ""}`);
        this.#audit(user.id, "added a device for notifications", input.kind, address);
      });
    } catch (error) { secrets.delete(user.id, secretName(id)); throw error; }
    if (before) this.#forget(before);
    this.#changed(user.id);
    return { device: this.#describe(this.#own(user.id, id), sessionId), topic: input.kind === "ntfy" ? (secret.topic ?? null) : null };
  }

  /** Another push address of the same browser. `other` is a device that had it until now. */
  #readdress(stored: Row, other: Row | undefined, secret: DeviceRow["secret"], endpoint: string, address: string): void {
    const { db, secrets } = this.#s, id = String(stored.id), userId = String(stored.user_id), before = secrets.get(userId, secretName(id));
    const gone = other && other.id !== stored.id ? other : undefined;
    secrets.set(userId, secretName(id), JSON.stringify(secret));
    try {
      db.transaction(() => {
        if (gone) this.#remove(gone);
        db.run("UPDATE notice_devices SET endpoint = ?, body = ?, failures = 0, problem = '', paused = NULL WHERE id = ?", endpoint, JSON.stringify({ ...(JSON.parse(String(stored.body)) as Body), address }), id);
      });
    } catch (error) { if (before) secrets.set(userId, secretName(id), before); throw error; }
    if (gone) this.#forget(gone);
    this.#changed(userId);
  }

  /** What still waits for a device loses the words that it is no longer to say. What was held in quiet hours is looked at again when they change. */
  #lookAgain(id: string, { text, quiet }: Change): void {
    if (text === undefined && quiet === undefined) return;
    const { db } = this.#s, levels = NoticeText.options.slice(0, NoticeText.options.indexOf(text ?? "text") + 1);
    for (const row of db.all("SELECT id, due_at, body FROM notice_waiting WHERE device_id = ?", id)) {
      const waiting = JSON.parse(String(row.body)) as Waiting;
      const words = Object.fromEntries(levels.filter((level) => waiting.words[level]).map((level) => [level, waiting.words[level]]));
      db.run("UPDATE notice_waiting SET due_at = ?, body = ? WHERE id = ?", quiet !== undefined && waiting.held ? Date.now() : Number(row.due_at), JSON.stringify({ ...waiting, words }), String(row.id));
    }
  }
  /** What is left out stays as it is. */
  update(userId: string, id: string, change: Change, sessionId = ""): NoticeDevice {
    const stored = this.#own(userId, id);
    const { kinds, text, quiet } = change;
    if (kinds?.includes("server") && stored.role !== "administrator") throw new UserError("refused", "Only an administrator can be told about the server.");
    if (quiet && !knowsZone(quiet.timeZone)) throw new UserError("invalid", "This server does not know that time zone.");
    const body: Body = { ...this.#body(stored), ...(kinds ? { kinds: NoticeKind.options.filter((kind) => kinds.includes(kind)) } : {}), ...(text ? { text } : {}), ...(quiet === undefined ? {} : { quiet }) };
    const name = change.name === undefined ? String(stored.name) : plainName(change.name);
    this.#s.db.transaction(() => {
      this.#s.db.run("UPDATE notice_devices SET name = ?, body = ? WHERE id = ?", name, JSON.stringify(body), id);
      this.#lookAgain(id, change);
    });
    this.#changed(userId);
    return this.#describe(this.#own(userId, id), sessionId);
  }

  #remove(stored: Row): void {
    this.#s.db.run("DELETE FROM notice_devices WHERE id = ?", String(stored.id));
    this.#audit(String(stored.user_id), "removed a device for notifications", String(stored.kind), this.#body(stored).address);
  }
  #forget(stored: Row): void {
    const userId = String(stored.user_id);
    this.#s.secrets.delete(userId, secretName(String(stored.id)));
    this.#changed(userId);
  }
  /** Its secret and what waits for it go too. */
  remove(userId: string, id: string): void {
    const stored = this.#own(userId, id);
    this.#s.db.transaction(() => { this.#remove(stored); });
    this.#forget(stored);
  }

  /** Ends the pause after all sessions ended. Only for a person at a browser who saw that the device works. */
  resume(userId: string, id: string): void {
    if (this.#s.db.run("UPDATE notice_devices SET paused = NULL WHERE id = ? AND user_id = ? AND paused = 'sessions-ended'", id, userId)) this.#changed(userId);
  }

  /** What came of sending something. That it worked ends a pause after failures, but not the one after all sessions ended: the message may have been on its way. */
  result(id: string, sent: Sent): void {
    const [stored] = this.#rows("d.id = ?", id);
    if (!stored) return;
    const { db } = this.#s, userId = String(stored.user_id);
    if (sent.ok) db.run("UPDATE notice_devices SET last_ok_at = ?, failures = 0, problem = '', paused = NULLIF(paused, 'failures') WHERE id = ?", Date.now(), id);
    else if (sent.gone) return this.remove(userId, id);
    else db.run("UPDATE notice_devices SET problem = ?, failures = failures + 1, paused = CASE WHEN paused IS NULL AND failures + 1 >= ? THEN 'failures' ELSE paused END WHERE id = ?", sent.problem, sent.pause ? 0 : mostFailures, id);
    this.#changed(userId);
  }
}
