import type { NoticeKind, NoticeText } from "@newharness/protocol";
import { addressOf } from "../address/address.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError, type Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type Channels, isUrgent, type Message, noAnswer, sendTo, type Sent } from "./channel.ts";
import type { DeviceRow, NoticeDevices } from "./devices.ts";
import type { AwayNotice } from "./notices.ts";
import { quietUntil } from "./quiet.ts";
import { duringQuiet, messageFor, more, signedOut, testWords, upTo, type Words } from "./words.ts";

/** What a row of `notice_waiting` holds as JSON. */
export type Waiting = {
  noticeId: string; kind: NoticeKind; conversationId: string | null; private: boolean; at: string; tries: number;
  /** For each level up to that of the device when the news came, and for a private one only `nothing`. Empty once it is held. */
  words: Partial<Record<NoticeText, Words>>;
  /** It came during quiet hours, so it is only counted when they end. */
  held?: true;
};
type Due = Waiting & { id: string };

const minute = 60_000;
/** So long somebody may still look or answer. */
const patience = 15_000;
const longestTry = 10_000;
const tryAgainAfter = [minute, 5 * minute, 30 * minute];
const mostInAnHour = 30;
/** The clock of a machine can be set or stand still, so the next row is looked for again after this time. */
const longestWait = 60 * minute;
const day = 24 * 60 * minute;
const failed = (problem: string): Sent => ({ ok: false, status: null, problem });
const notYet = "This is not available yet.";

/** Sends what nobody at a page has seen to the devices of that person: when it is time, and never more than was chosen for the device. */
export class Delivery {
  readonly #s: Services;
  readonly #devices: NoticeDevices;
  readonly #channels: Channels;
  /** When this server began to send, or null while it does not. */
  #since: number | null = null;
  #timer: NodeJS.Timeout | undefined;
  #daily: NodeJS.Timeout | undefined;
  #stopListening: (() => void) | undefined;
  readonly #closing = new AbortController();
  /** Devices that something is being sent to. Each gets one after the other, and none waits for another. */
  readonly #busy = new Set<string>();
  /** When each device was sent something in the last hour. */
  readonly #sent = new Map<string, { times: number[]; saidMore: boolean }>();

  constructor(services: Services, devices: NoticeDevices, channels: Channels) { this.#s = services; this.#devices = devices; this.#channels = channels; }

  /** What was due while the server did not run goes out now. */
  start(): void {
    this.#since = Date.now();
    this.#stopListening = this.#s.engine.notices.onAway((space, news) => { this.take(space, news); });
    this.lookAtSessions();
    this.#daily = setInterval(() => { this.lookAtSessions(); }, day).unref();
    this.wake();
  }
  /** What waits stays for the next start, also what was on its way. */
  close(): void {
    this.#since = null;
    this.#stopListening?.();
    clearTimeout(this.#timer);
    clearInterval(this.#daily);
    this.#closing.abort();
  }

  #offline(): boolean { return this.#s.settings().offline; }
  #log(what: string, error: unknown): void { this.#s.config.log(`Notifications: ${what}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }

  /** A browser is told only while the session that added it lasts. One that ran out says nothing by itself, so it is looked for. */
  lookAtSessions(): void {
    if (this.#since === null) return;
    try { for (const device of this.#devices.ofKind("push")) if (this.#isOver(device)) void this.#farewell(device); } catch (error) { this.#log("the signed-in browsers could not be read", error); }
  }
  #isOver({ kind, sessionId }: DeviceRow): boolean { return kind === "push" && (sessionId === null || !this.#s.accounts.sessionAlive(sessionId)); }
  /** Says once that this browser is signed out, and nothing else. The device goes first, with all that waits for it, so that nothing can follow. */
  async #farewell(device: DeviceRow): Promise<void> {
    try {
      this.#devices.remove(device.userId, device.id);
      const channel = this.#channels.get(device.kind);
      if (!channel || this.#offline()) return;
      await this.#send(channel, device, this.#message(device, signedOut, { kind: "test", conversationId: null, noticeId: newId() }));
    } catch (error) { this.#log("a browser that is signed out could not be told", error); }
  }

  /** Writes it down for each device that wants to hear of it. */
  take(space: UserSpace, news: AwayNotice): void {
    const { db } = this.#s;
    const body: Omit<Waiting, "words"> = { noticeId: news.id, kind: news.kind, conversationId: news.conversationId ?? null, private: news.private, at: now(), tries: 0 };
    db.transaction(() => {
      for (const { id, kinds, text, paused } of this.#devices.of(space.id)) {
        if (paused || !kinds.includes(news.kind)) continue;
        db.run("INSERT INTO notice_waiting (id, device_id, due_at, body) VALUES (?, ?, ?, ?)", newId(), id, Date.now() + patience, JSON.stringify({ ...body, words: upTo(news, text) } satisfies Waiting));
      }
    });
    this.wake();
  }

  /** Looks at what is due and waits for the next. To be called when something may be due sooner than before. */
  wake(): void {
    if (this.#since === null) return;
    let wait = minute;
    try {
      const free = this.#s.db.all("SELECT device_id, min(due_at) AS due_at FROM notice_waiting GROUP BY device_id").map((row) => ({ id: String(row.device_id), due: Number(row.due_at) })).filter(({ id }) => !this.#busy.has(id));
      const at = Date.now();
      for (const { id, due } of free) if (due <= at) void this.#serve(id);
      wait = Math.min(longestWait, ...free.filter(({ due }) => due > at).map(({ due }) => due - at));
    } catch (error) { this.#log("what waits could not be read", error); }
    this.#sleep(wait);
  }
  #sleep(wait: number): void { clearTimeout(this.#timer); this.#timer = setTimeout(() => { this.wake(); }, wait).unref(); }
  /** Everything that is due for one device. */
  async #serve(deviceId: string): Promise<void> {
    this.#busy.add(deviceId);
    let works = true;
    try {
      while (this.#since !== null) {
        const due = this.#s.db.all("SELECT id, body FROM notice_waiting WHERE device_id = ? AND due_at <= ? ORDER BY due_at, id", deviceId, Date.now());
        if (!due.length) break;
        try { await this.#next(deviceId, due.map((row: Row) => ({ ...(JSON.parse(String(row.body)) as Waiting), id: String(row.id) }))); } catch (error) {
          // Nothing is lost while the tables cannot be reached.
          if (error instanceof DatabaseError) throw error;
          this.#log("something could not be sent", error);
          // It would fail in the same way again, and hold up what comes after it.
          this.#drop(due.map((row) => String(row.id)));
        }
      }
    } catch (error) { works = false; this.#log("what waits could not be read", error); }
    this.#busy.delete(deviceId);
    if (works) this.wake(); else if (this.#since !== null) this.#sleep(minute);
  }

  #drop(ids: string[]): void { this.#s.db.transaction(() => { for (const id of ids) this.#s.db.run("DELETE FROM notice_waiting WHERE id = ?", id); }); }
  #dropAll(deviceId: string): void { this.#s.db.run("DELETE FROM notice_waiting WHERE device_id = ?", deviceId); }
  #put({ id, ...waiting }: Due, dueAt: number): void { this.#s.db.run("UPDATE notice_waiting SET due_at = ?, body = ? WHERE id = ?", dueAt, JSON.stringify(waiting), id); }

  /** One step for one device. Afterwards at least one of these rows is gone or due later. */
  async #next(deviceId: string, due: Due[]): Promise<void> {
    const device = this.#devices.row(deviceId);
    // It was removed, and what waited for it went with it.
    if (!device) return;
    if (this.#isOver(device)) return this.#farewell(device);
    if (device.paused) return this.#dropAll(deviceId);
    const channel = this.#channels.get(device.kind);
    if (!channel || this.#offline()) return this.#drop(due.map(({ id }) => id));

    const [open, over] = [[] as Due[], [] as string[]];
    for (const each of due) if (!device.kinds.includes(each.kind) || this.#isGone(device.userId, each)) over.push(each.id); else open.push(each);
    this.#drop(over);
    const [first] = open;
    if (!first) return;
    const until = device.quiet && quietUntil(device.quiet, new Date());
    if (until) return this.#s.db.transaction(() => { for (const each of open) this.#put({ ...each, words: {}, held: true }, until.getTime()); });

    const held = open.filter((each) => each.held);
    const batch = held.length ? held : [first];
    const room = this.#room(deviceId);
    if (room === "none") return this.#drop(batch.map(({ id }) => id));
    const message = room === "last" ? this.#message(device, more, { ...first, conversationId: null }) : held.length ? this.#counted(device, held) : this.#message(device, this.#wordsOf(device, first), first);

    const sent = await this.#send(channel, device, message);
    // What was on its way when the server stops is sent after the next start.
    if (this.#since === null) return;
    const ids = batch.map(({ id }) => id);
    if (!sent || (!sent.ok && this.#offline())) return this.#drop(ids);
    const { times } = this.#hour(deviceId);
    if (sent.ok) {
      this.#sent.set(deviceId, { times: [...times, Date.now()], saidMore: room === "last" });
      for (const id of this.#sent.keys()) if (!this.#hour(id).times.length) this.#sent.delete(id);
    }
    if (this.#result(deviceId, sent)) return;
    const wait = tryAgainAfter[Math.max(...batch.map(({ tries }) => tries))];
    if (sent.ok || wait === undefined) return this.#drop(ids);
    // Read again: the device may have come to say less meanwhile, and what it no longer says must not be written back.
    this.#s.db.transaction(() => {
      for (const { id } of batch) {
        const row = this.#s.db.get("SELECT body FROM notice_waiting WHERE id = ?", id);
        if (row) { const waiting = JSON.parse(String(row.body)) as Waiting; this.#put({ ...waiting, id, tries: waiting.tries + 1 }, Date.now() + wait); }
      }
    });
  }
  /** Writes down what came of it. True when the device gets nothing more for now: it is removed or paused, and what waits for it is gone. */
  #result(deviceId: string, sent: Sent): boolean {
    this.#devices.result(deviceId, sent);
    const device = this.#devices.row(deviceId);
    if (device?.paused) this.#dropAll(deviceId);
    return !device || device.paused !== null;
  }

  /** Whether it is no news any more. What was told before this start is not known, so it is asked where the conversation is kept. */
  #isGone(userId: string, { noticeId, kind, conversationId, private: isPrivate, at }: Waiting): boolean {
    const { engine, bus, spaces } = this.#s;
    const isThere = (): boolean => { try { return conversationId !== null && spaces.get(userId).has(conversationId); } catch { return false; } };
    if (this.#since !== null && Date.parse(at) >= this.#since) return engine.notices.isGone(noticeId) || (conversationId !== null && !isThere());
    if (conversationId === null) return false;
    // A private conversation ends with the server.
    if (isPrivate || bus.looksAt(userId, conversationId) || !isThere()) return true;
    return kind === "reply" && !spaces.get(userId).conversation(conversationId).unread;
  }

  #hour(deviceId: string): { times: number[]; saidMore: boolean } {
    const { times = [], saidMore = false } = this.#sent.get(deviceId) ?? {};
    return { times: times.filter((at) => at > Date.now() - 60 * minute), saidMore };
  }
  /** `last`: only to say that there is more. */
  #room(deviceId: string): "some" | "last" | "none" {
    const { times, saidMore } = this.#hour(deviceId);
    return times.length < mostInAnHour ? "some" : saidMore ? "none" : "last";
  }

  /** The lower of what was chosen when the news came and what is chosen now. */
  #wordsOf({ text }: DeviceRow, { words }: Waiting): Words {
    const nothing = messageFor({ private: true, title: "", state: "", text: "" }, "nothing");
    return (text === "text" && words.text) || (text !== "nothing" && words.title) || nothing;
  }
  /** One line for all of them. It leads to the conversation when they are about the same one. */
  #counted(device: DeviceRow, held: Due[]): Message {
    const about = held.find(({ kind }) => isUrgent(kind)) ?? (held[0] as Due);
    const same = held.every(({ conversationId, kind }) => conversationId === about.conversationId && (conversationId !== null || kind === about.kind));
    return this.#message(device, duringQuiet(held.length), same ? about : { ...about, conversationId: null }, same);
  }
  #message(device: DeviceRow, words: Words, about: Pick<Waiting, "noticeId" | "conversationId"> & { kind: Message["kind"] }, leadsThere = words !== more): Message {
    const { kind, conversationId, noticeId } = about;
    // The address with a certificate, when the server has one. Otherwise the one at which the device was added.
    const base = addressOf(this.#s).origin() ?? device.origin;
    const place = conversationId !== null ? `#/c/${encodeURIComponent(conversationId)}` : leadsThere && kind === "server" ? "#/settings/address" : "";
    return { ...words, link: `${base}/${place}`, kind, conversationId, mark: sha256(conversationId ?? noticeId).slice(0, 32), at: now(), tag: conversationId ?? noticeId };
  }

  /** Undefined when nothing may be sent to that person. A channel that fails in a way of its own, or does not end, is a failure like another. */
  async #send(channel: NonNullable<ReturnType<Channels["get"]>>, device: DeviceRow, message: Message): Promise<Sent | undefined> {
    const tooLong = new AbortController();
    const signal = AbortSignal.any([tooLong.signal, this.#closing.signal]);
    const timer = setTimeout(() => { tooLong.abort(); }, longestTry).unref();
    let stop = (): void => undefined;
    const ended = new Promise<Sent>((resolve) => { stop = () => { resolve(failed(noAnswer)); }; signal.addEventListener("abort", stop, { once: true }); });
    try { return await Promise.race([sendTo(this.#s, channel, device, message, signal), ended]); } catch (error) {
      // Not its words: they can hold the address, which can be a secret.
      this.#s.config.log(`Notifications: ${device.kind} failed: ${error instanceof Error ? error.name : "unknown"}`);
      return failed("It did not work. The administrator can see the details in the log.");
    } finally { clearTimeout(timer); signal.removeEventListener("abort", stop); }
  }

  /** Sends at once, also in quiet hours and to a device that is paused. That it works ends a pause after failures, but not the one after all sessions ended. */
  async test(deviceId: string): Promise<Sent> {
    const device = this.#devices.row(deviceId), channel = device && this.#channels.get(device.kind);
    if (!channel) return failed(notYet);
    if (this.#isOver(device)) { await this.#farewell(device); return failed("That browser is signed out, so it was removed."); }
    if (this.#offline()) return failed("Offline mode is on.");
    const sent = await this.#send(channel, device, this.#message(device, testWords, { kind: "test", conversationId: null, noticeId: newId() }));
    if (!sent) return failed("This account is not in use any more.");
    // That the server stopped says nothing about the device.
    if (!this.#closing.signal.aborted && (sent.ok || !this.#offline())) this.#result(deviceId, sent);
    return sent;
  }
}
