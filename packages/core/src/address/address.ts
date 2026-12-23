import type { AddressSetting } from "@newharness/nethelper";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import type { UserSpaces } from "../users/space.ts";
import { reach } from "./reach.ts";
import { readAddress, type SavedAddress } from "./store.ts";

type Parts = Pick<Services, "spaces" | "config" | "db" | "secrets" | "network">;

/** The name of an address as the network helper compares it: without its port, and without the brackets of an IPv6 address. */
const nameOf = ({ url }: SavedAddress): string => new URL(url).hostname.replace(/^\[|\]$/g, "");
const originOf = ({ url }: SavedAddress): string => new URL(url).origin;
/** What a host below the server's own name gets when nothing is registered for it: nothing. */
const nothingHere: Route = async () => false;

/** The https address of this server, and the names below it that single features answer at. */
export class Address {
  readonly #parts: Parts;
  readonly #routes = new Map<string, Route>();
  constructor(parts: Parts) { this.#parts = parts; }

  /** What was set while the server runs. One whose address is set where it is started has nothing of the kind. */
  #saved(): { current: SavedAddress | null; proposed: SavedAddress | null } {
    return this.#parts.config.homeNetwork ? readAddress(this.#parts.db) : { current: null, proposed: null };
  }
  /** The address in use when its certificate also holds for the names below it. */
  #wide(): SavedAddress | null { const { current } = this.#saved(); return current?.way === "name" ? current : null; }

  /** The https address in use, also one set where the server is started. Null without one. */
  origin(): string | null {
    const { homeNetwork, origin } = this.#parts.config;
    if (!homeNetwork) return origin.startsWith("https:") ? new URL(origin).origin : null;
    const { current } = this.#saved();
    return current && originOf(current);
  }
  reach(): "home" | "public" { return reach(this.#parts.config); }

  /** The addresses at which a proxy in front answers, in use or being tried. */
  fronts(): string[] {
    const { current, proposed } = this.#saved();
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
    if (this.#wide()) this.apply().catch((error: unknown) => this.#parts.config.log(`Address: ${String(error)}`));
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
    const { proposed } = this.#saved();
    return proposed && nameOf(proposed) === name ? undefined : nothingHere;
  }

  #setting(): AddressSetting {
    const { db, secrets } = this.#parts;
    const { current, proposed, plain } = readAddress(db);
    const wide = this.#wide();
    const key = current?.certificate === undefined ? undefined : secrets.get(SERVER_OWNER, "address-key");
    return {
      // The first is the one people are sent to.
      hosts: [...new Set([...[current, proposed].flatMap((one) => (one ? [nameOf(one)] : [])), ...(wide ? [...this.#routes.keys()].map((label) => `${label}.${nameOf(wide)}`) : [])])],
      proxies: [], tls: current?.certificate !== undefined && key !== undefined ? { cert: current.certificate, key } : null, plain,
    };
  }
  /** Tells the network helper which names it answers to and with which certificate. It keeps what it heard last, so it is told at every start, also that there is nothing. */
  async apply(): Promise<void> {
    if (this.#parts.config.homeNetwork) await this.#parts.network.useAddress(this.#setting());
  }
}

const known = new WeakMap<UserSpaces, Address>();
/** That of this server. Several can run in one process. */
export function addressOf(services: Parts): Address {
  let address = known.get(services.spaces);
  if (!address) known.set(services.spaces, (address = new Address(services)));
  return address;
}
