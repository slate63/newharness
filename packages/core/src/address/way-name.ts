import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import { readServerSettings } from "../storage/settings.ts";
import { Authority, AuthorityError } from "./acme.ts";
import { type Address, type AddressSecret, isSame } from "./address.ts";
import { addressAt, homeAddress, type WayWork } from "./handlers.ts";
import { fullName, hostsOf, NameError, nameWork, titleOf } from "./names.ts";
import { certificateRequest } from "./openssl.ts";
import { isLate, offlineWords, renewalOf, tellAdministrators, zoneOf } from "./renew.ts";
import type { CertificateWork, ProposedAddress, SavedAddress } from "./store.ts";

const letsEncrypt = "https://acme-v02.api.letsencrypt.org/directory";

/** In milliseconds: how long a proof stands before the authority is told to look, the first time and after each look in vain. */
const beforeLook = [30_000, 120_000, 600_000];
/** How long the authority may take to look, and how soon it is asked again what it found. */
const longestLook = 60_000, soon = 5000;
/** After this long somebody who could not be reached is tried again: for an address that is being tried, and for the one in use. */
const again = { proposed: 600_000, current: 3_600_000 };
const whileOffline = 60_000;
/** A day, with room for a clock that is a little late. */
const aDay = 23 * 3_600_000;

type Which = "proposed" | "current";
/** What ends the work, in words for a person. */
class Stop extends Error {}
const newKey = (): string => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

/**
 * A name at a name service, and a certificate for it from a public authority. The work is done in small steps. Each is saved before the next begins,
 * and waiting is only a time that is saved too, so a restart loses nothing.
 */
export class NameWay implements WayWork<"name"> {
  readonly #s: Services;
  readonly #address: Address;
  readonly #directory: string;
  /** One look follows the other. */
  #turn: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  /** When the server last thought about renewing. */
  #decidedAt: number | undefined;
  constructor(services: Services, address: Address, directory = letsEncrypt) { this.#s = services; this.#address = address; this.#directory = directory; }

  /** Whom the server may ask: nobody until this way is chosen, and nobody again once it failed. */
  hosts(): string[] {
    const { current, proposed } = this.#address.saved();
    const used = [current, proposed?.step === "failed" ? null : proposed].flatMap((one) => (one?.way === "name" && one.service ? hostsOf(one.service) : []));
    return used.length ? [...new Set([`${new URL(this.#directory).hostname}:443`, ...used])] : [];
  }

  propose: WayWork<"name">["propose"] = async (input, caller) => {
    const name = fullName(input.service, input.name), home = homeAddress(input.home), token = input.token.trim();
    if (!/^[\x21-\x7e]+$/.test(token)) throw new UserError("invalid", "The token has a space or another character that no token has. Copy it again.");
    return {
      proposed: { url: addressAt(name, caller, this.#address.fronts()), way: "name", service: input.service, home, step: "name", checks: [], work: { looks: 0 } },
      secrets: { "address-token": token, "address-acme": newKey(), "address-key": newKey() },
    };
  };
  look = (renew = false): Promise<void> => {
    const run = this.#turn.then(async () => {
      if (this.#closed || !this.#s.config.homeNetwork) return;
      try {
        const current = this.#read("current");
        // Whoever asks by hand does not wait for the next try. What an authority asked to wait for is kept.
        if (renew && current && !current.work) this.#save(current, { next: 0 });
        await this.#go("proposed", false);
        await this.#go("current", renew);
        this.#tellLate();
      } finally { this.#watch(); }
    });
    this.#turn = run.catch(() => undefined);
    return run;
  };
  remove = async (): Promise<void> => { clearTimeout(this.#timer); };
  close(): void { this.#closed = true; clearTimeout(this.#timer); }

  #read(which: Which): SavedAddress | ProposedAddress | null {
    const { current, proposed } = this.#address.saved();
    if (which === "current") return current?.way === "name" ? current : null;
    return proposed?.way === "name" && proposed.step !== "failed" ? proposed : null;
  }
  #secret(which: Which, name: AddressSecret): string {
    const value = this.#s.secrets.get(SERVER_OWNER, which === "proposed" ? `${name}-next` : name);
    if (value === undefined) throw new Stop("The server has lost a secret of this address. Remove it and set it up again.");
    return value;
  }
  #save(was: SavedAddress, change: Partial<ProposedAddress>): void {
    if ("at" in was) return this.#address.note((was as ProposedAddress).at, () => change);
    const { step: _step, checks: _checks, ...rest } = change;
    this.#address.noteCurrent(was, rest);
  }
  /** Goes on by itself when the first of the saved times has come. */
  #watch(): void {
    clearTimeout(this.#timer);
    if (this.#closed) return;
    const times = (["proposed", "current"] as const).flatMap((which) => this.#read(which)?.next || []);
    if (times.length) this.#timer = setTimeout(() => void this.look().catch((error: unknown) => this.#log(error)), Math.min(Math.max(1000, Math.min(...times) - Date.now()), 2 ** 31 - 1)).unref();
  }
  #log(error: unknown): void { this.#s.config.log(`Address: ${error instanceof Error ? error.message : String(error)}`); }
  #time(at: Date): string { return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zoneOf(this.#s) }).format(at); }

  /** Does what can be done now, up to the next wait. */
  async #go(which: Which, renew: boolean): Promise<void> {
    let wanted = renew;
    for (;;) {
      const saved = this.#read(which);
      if (!saved || this.#closed) return;
      const isPointed = saved.pointed === saved.home;
      if (readServerSettings(this.#s.db).offline) return this.#offline(which, saved, isPointed);
      if (which === "current" && isPointed && !saved.work) {
        try {
          if (!wanted && !(await this.#isDue(saved))) {
            if (saved.next) this.#save(saved, { next: 0 });
            return;
          }
        } catch (error) { return this.#failed(which, saved, error); }
        wanted = false;
        this.#save(saved, { work: { looks: 0 }, next: 0 });
        continue;
      }
      if (which === "proposed" && isPointed && !saved.work) return;
      if ((saved.next ?? 0) > Date.now()) return;
      try { await this.#step(which, saved, isPointed); } catch (error) { return this.#failed(which, saved, error); }
    }
  }
  /** Asked once a day, however often there is something else to do. */
  async #isDue(saved: SavedAddress): Promise<boolean> {
    if (saved.certificate === undefined || (this.#decidedAt !== undefined && Date.now() >= this.#decidedAt && Date.now() - this.#decidedAt < aDay)) return false;
    this.#decidedAt = Date.now();
    const at = renewalOf(saved.certificate, await this.#authority("current").renewal(saved.certificate));
    this.#save(saved, { renewsAt: at.toISOString() });
    return at.getTime() <= Date.now();
  }
  #offline(which: Which, saved: SavedAddress, isPointed: boolean): void {
    if (which === "proposed") {
      if (!isPointed || saved.work) this.#save(saved, { problem: "Offline mode is on, so nobody can be asked for a certificate. This goes on by itself once it is off.", next: Date.now() + whileOffline });
      return;
    }
    const { certificate } = saved;
    if (certificate === undefined) return;
    const isDue = Date.now() >= (saved.renewsAt ? Date.parse(saved.renewsAt) : renewalOf(certificate, null).getTime());
    if (!isDue && isPointed && !saved.work) return;
    this.#decidedAt = undefined;
    this.#save(saved, { problem: offlineWords(certificate, zoneOf(this.#s)), next: Date.now() + again.current });
  }

  #authority(which: Which): Authority {
    return new Authority({ directory: this.#directory, fetch: this.#s.fetchFor("certificate", SERVER_OWNER), key: createPrivateKey(this.#secret(which, "address-acme")), log: (line) => this.#log(line) });
  }
  #names(which: Which, saved: SavedAddress) {
    if (!saved.service) throw new Stop("The server does not know who keeps this name. Remove it and set it up again.");
    return nameWork(saved.service, { token: this.#secret(which, "address-token"), fetch: this.#s.fetchFor("certificate", SERVER_OWNER), log: (line) => this.#log(line) });
  }

  /** One request or a few that belong together, and then what is known is saved. */
  async #step(which: Which, saved: SavedAddress, isPointed: boolean): Promise<void> {
    const name = new URL(saved.url).hostname, { home = "", work } = saved, names = this.#names(which, saved);
    const save = (next: CertificateWork, change: Partial<ProposedAddress> = {}) => this.#save(saved, { work: next, problem: "", next: 0, ...change });
    if (!isPointed) {
      await names.point(name, home);
      return this.#save(saved, { pointed: home, problem: "", next: 0, step: "proof" });
    }
    // Only an address that was to be pointed somewhere else has no work left here.
    if (!work) return;
    const authority = this.#authority(which);
    let { order } = work;
    if (!order) {
      const { terms } = await authority.account(true);
      // A new order after a look in vain keeps the count of looks.
      return save({ looks: work.looks, order: await authority.order([name, `*.${name}`]) }, { step: "proof", ...(terms && { terms }) });
    }

    const wanted = order.proofs.find(({ status }) => status !== "valid");
    if (wanted && order.status !== "invalid") {
      // One value fits at a time, so the second proof is written only after the first was accepted.
      if (work.written !== wanted.value) {
        await names.prove(name, wanted.value);
        return save({ looks: work.looks, order, written: wanted.value }, { next: Date.now() + (beforeLook[work.looks] ?? 0) });
      }
      order = work.askedAt === undefined ? await authority.prove(order, wanted.name) : await authority.refresh(order);
      const proof = order.proofs.find((one) => one.name === wanted.name), askedAt = work.askedAt ?? Date.now();
      if (proof?.status === "valid") return save({ looks: 0, order, written: work.written });
      const isOver = order.status === "invalid" || proof?.status === "invalid";
      if (!isOver && !proof?.problem && Date.now() - askedAt < longestLook) return save({ ...work, order, askedAt }, { next: this.#soon(order.askAt) });
      this.#log(`The certificate authority did not accept the proof for ${wanted.name}. ${proof?.problem ?? ""}`);
      const looks = work.looks + 1;
      if (looks >= beforeLook.length) throw new Stop("The name service has not published the proof yet. Try again in an hour.");
      // Most authorities end the order with the first look in vain. Then a new one is needed, with a new proof.
      return isOver ? save({ looks }) : save({ looks, order, written: work.written }, { next: Date.now() + (beforeLook[looks] ?? 0) });
    }

    const key = createPrivateKey(this.#secret(which, "address-key"));
    if (order.status === "ready") {
      if (work.written !== undefined) {
        await this.#tidy(which, saved);
        return save({ looks: 0, order }, { step: "certificate" });
      }
      try { order = await authority.finish(order, await certificateRequest(key, order.names)); } catch (error) {
        // It was sent before a restart already.
        if (!(error instanceof AuthorityError) || error.type !== "orderNotReady") throw error;
        order = await authority.refresh(order);
      }
      return save({ looks: 0, order }, { step: "certificate", next: order.status === "valid" ? 0 : this.#soon(order.askAt) });
    }
    if (order.status !== "valid") {
      order = await authority.refresh(order);
      if (order.status === "invalid") throw new Stop(`The certificate authority made no certificate. ${order.problem}`.trim());
      return save({ ...work, order }, { next: order.status === "ready" || order.status === "valid" ? 0 : this.#soon(order.askAt) });
    }
    const certificate = await authority.certificate(order, key);
    await this.#take(saved, certificate, renewalOf(certificate, await authority.renewal(certificate)));
  }
  #soon(askAt: string | null): number { return Math.max(Date.now() + soon, askAt ? Date.parse(askAt) : 0); }
  /** The address goes on with its new certificate, or for the first time with one, so that a phone can try it. */
  async #take(was: SavedAddress, certificate: string, renewsAt: Date): Promise<void> {
    const made = { certificate, renewsAt: renewsAt.toISOString(), problem: "" };
    await this.#address.change(({ current, proposed }) => {
      if ("at" in was) {
        if (!proposed || proposed.at !== was.at) return {};
        const { work: _work, next: _next, ...rest } = proposed;
        return { proposed: { ...rest, ...made, step: "check" } };
      }
      if (!current || !isSame(current, was)) return {};
      const { work: _work, next: _next, toldAt: _toldAt, ...rest } = current;
      return { current: { ...rest, ...made } };
    });
  }
  /** Takes the proof away again. It does no harm if that fails. */
  async #tidy(which: Which, saved: SavedAddress): Promise<void> {
    try { await this.#names(which, saved).clear(new URL(saved.url).hostname); } catch (error) { this.#log(error); }
  }

  async #failed(which: Which, was: SavedAddress, error: unknown): Promise<void> {
    if (error instanceof AuthorityError || error instanceof NameError) {
      const who = error instanceof AuthorityError ? "The certificate authority" : titleOf(was.service ?? "duckdns");
      if (error.reason === "wait") {
        const until = error.until ?? new Date(Date.now() + again.current);
        return this.#save(was, { problem: `${who} asks us to wait until ${this.#time(until)}. This goes on by itself.`, next: until.getTime() });
      }
      if (error.reason === "unreachable") {
        const until = new Date(Date.now() + again[which]);
        return this.#save(was, { problem: `${error.message} It is tried again at ${this.#time(until)}.`, next: until.getTime() });
      }
    }
    const isForPeople = error instanceof AuthorityError || error instanceof NameError || error instanceof Stop || error instanceof UserError;
    this.#log(error);
    const problem = isForPeople ? error.message : "Something went wrong in the server. Its log says what.";
    if (was.work?.written !== undefined) await this.#tidy(which, was);
    await this.#address.change(({ current, proposed }) => {
      if ("at" in was) {
        if (!proposed || proposed.at !== was.at) return {};
        // What was entered did not work, so nothing of it is kept.
        this.#address.keepNext({});
        const { work: _work, next: _next, ...rest } = proposed;
        return { proposed: { ...rest, step: "failed", problem } };
      }
      if (!current || !isSame(current, was)) return {};
      // The next daily look begins anew.
      const { work: _work, next: _next, ...rest } = current;
      return { current: { ...rest, problem, ...(rest.pointed !== rest.home && { next: Date.now() + again.current }) } };
    });
  }

  /** Once a day, while the certificate is near its end and something keeps it from being renewed. */
  #tellLate(): void {
    const current = this.#read("current");
    if (!current?.certificate || !current.problem || !isLate(current.certificate) || Date.now() - (current.toldAt ?? 0) < aDay) return;
    tellAdministrators(this.#s, current.certificate, readServerSettings(this.#s.db).offline ? null : current.problem);
    this.#save(current, { toldAt: Date.now() });
  }
}
