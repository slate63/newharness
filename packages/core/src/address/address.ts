import type { AddressSetting } from "@newharness/nethelper";
import { UserError } from "../errors.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import type { UserSpaces } from "../users/space.ts";
import { reach } from "./reach.ts";
import { type AddressState, isOver, type ProposedAddress, readAddress, type SavedAddress, triedFor, writeAddress } from "./store.ts";

type Parts = Pick<Services, "spaces" | "config" | "db" | "secrets" | "network" | "accounts" | "bus">;

/** The name of an address as the network helper compares it: without its port, and without the brackets of an IPv6 address. */
const nameOf = ({ url }: SavedAddress): string => new URL(url).hostname.replace(/^\[|\]$/g, "");
const originOf = ({ url }: SavedAddress): string => new URL(url).origin;

/** Whether it is still the one that was read before some work, with the same certificate. */
export const isSame = (now: SavedAddress, was: SavedAddress): boolean => now.url === was.url && now.way === was.way && now.certificate === was.certificate;

/** What the server keeps for an address it has a certificate for. Those of a proposal end in `-next`. */
export const addressSecrets = ["address-key", "address-acme", "address-token"] as const;
export type AddressSecret = (typeof addressSecrets)[number];
const allSecrets = addressSecrets.flatMap((name) => [name, `${name}-next`]);

/** What a host below the server's own name gets when nothing is registered for it: nothing. */
const nothingHere: Route = async () => false;

/** The https address of this server, and the names below it that single features answer at. */
export class Address {
  readonly #parts: Parts;
  readonly #routes = new Map<string, Route>();
  /** The change that is being made. The next one waits for it. */
  #turn: Promise<unknown> = Promise.resolve();
  #ends: NodeJS.Timeout | undefined;
  /** What was answered already and is still to be done. */
  #later: { timer: NodeJS.Timeout; work: () => void } | undefined;
  constructor(parts: Parts) { this.#parts = parts; }

  /** What was set while the server runs. One whose address is set where it is started has nothing of the kind. */
  saved(): AddressState {
    if (!this.#parts.config.homeNetwork) return { current: null, proposed: null, plain: true };
    const state = readAddress(this.#parts.db);
    return state.proposed && isOver(state.proposed) ? { ...state, proposed: null } : state;
  }
  /** The address in use when its certificate also holds for the names below it. */
  #wide(): SavedAddress | null { const { current } = this.saved(); return current?.way === "name" ? current : null; }

  /** The https address in use, also one set where the server is started. Null without one. */
  origin(): string | null {
    const { homeNetwork, origin } = this.#parts.config;
    if (!homeNetwork) return origin.startsWith("https:") ? new URL(origin).origin : null;
    const { current } = this.saved();
    return current && originOf(current);
  }
  reach(): "home" | "public" { return reach(this.#parts.config); }

  /** The addresses at which a proxy in front answers, in use or being tried. */
  fronts(): string[] {
    const { current, proposed } = this.saved();
    return [current, proposed].flatMap((one) => (one?.way === "front" ? [originOf(one)] : []));
  }

  /** The address of what was registered with `serve`. Null when nothing was, or when the server has no certificate for such names. */
  hostFor(label: string): string | null {
    const wide = this.#wide();
    return wide && this.#routes.has(label) ? `https://${label}.${new URL(wide.url).host}` : null;
  }
  /**
   * Registers a label with the only route that answers there. Nobody is signed in at such a host, and what the route answers can neither set a
   * cookie nor leave its sandbox. Returns how to take it back.
   */
  serve(label: string, route: Route): () => void {
    if (!/^[a-z0-9-]{1,63}$/.test(label)) throw new Error(`"${label}" cannot be a part of a name.`);
    if (this.#routes.has(label)) throw new Error(`Something answers at "${label}" already.`);
    this.#routes.set(label, route);
    this.#labelsChanged();
    return () => {
      if (this.#routes.get(label) !== route) return;
      this.#routes.delete(label);
      this.#labelsChanged();
    };
  }
  #labelsChanged(): void {
    if (this.#wide()) this.apply().catch((error: unknown) => this.#log(error));
  }

  /** The only route for a host below the server's name, whatever its port. Undefined for the server's own hosts. */
  routeFor(host: string | undefined): Route | undefined {
    const wide = this.#wide();
    if (!wide || !URL.canParse(`https://${host}`)) return undefined;
    const name = new URL(`https://${host}`).hostname.replace(/\.$/, "");
    const end = `.${nameOf(wide)}`;
    if (!name.endsWith(end)) return undefined;
    const route = this.#routes.get(name.slice(0, -end.length));
    if (route) return route;
    // A new address that is being tried may lie below the one in use.
    const { proposed } = this.saved();
    return proposed && nameOf(proposed) === name ? undefined : nothingHere;
  }

  #setting(): AddressSetting {
    const { secrets } = this.#parts;
    const { current, proposed, plain } = this.saved();
    const wide = this.#wide();
    const pairOf = (one: SavedAddress | null, name: string) => {
      const key = one?.certificate === undefined ? undefined : secrets.get(SERVER_OWNER, name);
      return one?.certificate !== undefined && key !== undefined ? { cert: one.certificate, key } : null;
    };
    const tried = pairOf(proposed, "address-key-next");
    return {
      // The first is the one people are sent to.
      hosts: [...new Set([...[current, proposed].flatMap((one) => (one ? [nameOf(one), ...(one.names ?? [])] : [])), ...(wide ? [...this.#routes.keys()].map((label) => `${label}.${nameOf(wide)}`) : [])])],
      proxies: current?.proxy ? [current.proxy] : [], tls: pairOf(current, "address-key"), ...(tried && { tried }), plain,
    };
  }
  /**
   * Tells the network helper which names it answers to and with which certificate, and whom the server may ask for one. It keeps what it heard last,
   * so it is told at every start, also that there is nothing.
   */
  async apply(): Promise<void> {
    const { config, network } = this.#parts;
    if (!config.homeNetwork) return;
    await network.useAddress(this.#setting());
    await network.apply();
  }

  #log(error: unknown): void { this.#parts.config.log(`Address: ${String(error)}`); }
  /** Says to administrators that something about the address is different now. */
  tell(): void {
    const { accounts, bus } = this.#parts;
    for (const { id, role } of accounts.users()) if (role === "administrator") bus.toUser(id, { type: "address.changed" });
  }
  /**
   * The way to change the address. `make` gets what is saved, may change the secrets of the address, and gives back what is to be different. When the
   * network helper refuses the result, all of it is put back, so what worked goes on working. One change follows the other: putting one back must
   * not undo another.
   */
  change(make: (state: AddressState) => Partial<AddressState>): Promise<void> {
    const work = this.#turn.then(async () => {
      const { db, secrets } = this.#parts;
      const before = readAddress(db);
      const kept = allSecrets.map((name) => [name, secrets.get(SERVER_OWNER, name)] as const);
      try {
        const change = make(this.saved());
        writeAddress(db, { ...this.saved(), ...change });
        await this.apply();
      } catch (error) {
        for (const [name, value] of kept) this.#keep(name, value);
        writeAddress(db, before);
        if (error instanceof UserError) throw error;
        // The helper has kept what it had. Labels may have come or gone meanwhile.
        this.apply().catch((again: unknown) => this.#log(again));
        throw new UserError("unavailable", `The server could not answer in that way, so nothing was changed: ${(error as Error).message}`);
      }
      this.#watch();
      this.tell();
    });
    this.#turn = work.catch(() => undefined);
    return work;
  }
  #keep(name: string, value: string | undefined): void {
    const { secrets } = this.#parts;
    if (secrets.get(SERVER_OWNER, name) === value) return;
    if (value === undefined) secrets.delete(SERVER_OWNER, name); else secrets.set(SERVER_OWNER, name, value);
  }
  /** For use inside `change`: the secrets of a new proposal in place of those of the one before. */
  keepNext(given: Partial<Record<AddressSecret, string>>): void { for (const name of addressSecrets) this.#keep(`${name}-next`, given[name]); }
  /** For use inside `change`: the secrets of the proposal become those of the address in use, whose own are forgotten. */
  takeNext(): void {
    for (const name of addressSecrets) this.#keep(name, this.#parts.secrets.get(SERVER_OWNER, `${name}-next`));
    this.keepNext({});
  }
  /** Notes something about the proposal the network helper need not know. Nothing happens when another has taken its place. */
  note(at: number, change: (proposed: ProposedAddress) => Partial<ProposedAddress>): void {
    const { proposed } = this.saved();
    if (proposed?.at !== at) return;
    writeAddress(this.#parts.db, { proposed: { ...proposed, ...change(proposed) } });
    this.tell();
  }
  /** The same for the address in use. Nothing happens when it has another certificate by now, or is gone. */
  noteCurrent(was: SavedAddress, change: Partial<SavedAddress>): void {
    const { current } = this.saved();
    if (!current || !isSame(current, was)) return;
    writeAddress(this.#parts.db, { current: { ...current, ...change } });
    this.tell();
  }

  /** Takes a proposal whose time is over off the record, with its secrets. */
  async #dropOld(): Promise<void> {
    const { proposed } = readAddress(this.#parts.db);
    if (proposed && isOver(proposed)) await this.change(() => { this.keepNext({}); return {}; });
  }
  #watch(): void {
    clearTimeout(this.#ends);
    const { proposed } = readAddress(this.#parts.db);
    if (proposed) this.#ends = setTimeout(() => void this.#dropOld().catch((error: unknown) => this.#log(error)), Math.max(0, proposed.at + triedFor - Date.now())).unref();
  }
  /** Gives up the address in use a little later, because the page that asked for it may stand there and wait for the answer. */
  removeLater(ms: number, then: () => void): void {
    const url = this.saved().current?.url;
    let isRemoved = false;
    const make = (state: AddressState): Partial<AddressState> => {
      // Another may have come into use meanwhile.
      if (!url || state.current?.url !== url) return {};
      isRemoved = true;
      for (const name of addressSecrets) this.#keep(name, undefined);
      // Without a certificate nothing but the plain address is left.
      return { current: null, plain: true };
    };
    if (this.#later) clearTimeout(this.#later.timer);
    const timer = setTimeout(() => {
      this.#later = undefined;
      this.change(make).then(() => { if (isRemoved) then(); }).catch((error: unknown) => {
        this.#log(error);
        // It is still there, although the page shows it as gone.
        this.tell();
      });
    }, ms);
    // When the server is stopped before, the network helper hears of it at the next start.
    this.#later = { timer, work: () => { writeAddress(this.#parts.db, make(this.saved())); } };
  }

  async start(): Promise<void> {
    if (!this.#parts.config.homeNetwork) return;
    try { await this.apply(); } finally {
      this.#watch();
    }
  }
  close(): void {
    clearTimeout(this.#ends);
    if (!this.#later) return;
    clearTimeout(this.#later.timer);
    this.#later.work();
    this.#later = undefined;
  }
}

const known = new WeakMap<UserSpaces, Address>();
/** That of this server. Several can run in one process. */
export function addressOf(services: Parts): Address {
  let address = known.get(services.spaces);
  if (!address) known.set(services.spaces, (address = new Address(services)));
  return address;
}
