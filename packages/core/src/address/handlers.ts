import { X509Certificate } from "node:crypto";
import { addressInRanges } from "@newharness/nethelper";
import type { AddressStatus, AddressWay, Params } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Caller, Handler, Handlers, Services } from "../server/services.ts";
import { readServerSettings } from "../storage/settings.ts";
import type { Address, AddressSecret } from "./address.ts";
import { type Checks, needed } from "./check.ts";
import { isPrivateHost } from "./reach.ts";
import type { ProposedAddress } from "./store.ts";

type Input<W extends AddressWay> = Extract<Params<"address.propose">, { way: W }>;
/** What one way to an address does. The rest is the same for all. */
export type WayWork<W extends AddressWay = AddressWay> = {
  /** Looks at what was entered and says what is to be tried, with its secrets. It saves nothing itself, so that all of it can be put back. */
  propose: (input: Input<W>, caller: Caller) => Promise<{ proposed: Omit<ProposedAddress, "at">; secrets?: Partial<Record<AddressSecret, string>> }>;
  /** Goes on with what is still to be done for the address in use and the one that is being tried. Asked after a proposal, at the start, every day, and by hand. `renew`: a new certificate is wanted now for the address in use. */
  look: (renew?: boolean) => Promise<void>;
  /** After an address of this way is not in use any more. */
  remove: () => Promise<void>;
};
/** A way that is missing cannot be chosen in this version. */
export type Ways = { [W in AddressWay]?: WayWork<W> };

/** How long after its answer an address goes. */
const removedAfter = 2000;

const portOf = ({ port, protocol }: URL): string => port || (protocol === "https:" ? "443" : "80");
/**
 * The https address with a new name and the port the browser uses now. The server does not know that port itself: Docker may publish another than
 * the one it listens on.
 */
export function addressAt(name: string, { origin }: Pick<Caller, "origin">, fronts: readonly string[]): string {
  if (fronts.includes(origin)) throw new UserError("invalid", "This page came through a proxy, so the server cannot tell its own port. Open it at the server's own address first.");
  return new URL(`https://${name}:${portOf(new URL(origin))}`).origin;
}

/** Of each kind apart, because an IPv6 address can carry a private IPv4 one inside and still be public. Neither the machine itself nor what only works on one cable is among them. */
const atHome = { four: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"], six: ["fc00::/7"] };
/** A private address that a name can lead to. */
export function homeAddress(text: string): string {
  const address = text.trim();
  if (!addressInRanges(address, address.includes(":") ? atHome.six : atHome.four)) throw new UserError("invalid", "Enter the private address of this server at home, such as 192.168.1.20.");
  return address;
}

export const frontWay = (address: Address): WayWork<"front"> => ({
  propose: async ({ url: text }, { origin }) => {
    const url = URL.canParse(text.trim()) ? new URL(text.trim()) : undefined;
    const name = url?.hostname ?? "";
    if (!url || url.protocol !== "https:" || url.href !== `${url.origin}/`) throw new UserError("invalid", "Enter the address of the proxy with https:// and a name, and nothing after it, such as https://nas.example.");
    // A number always has this form once it was read as an address.
    if (/^[\d.]+$/.test(name) || name === "localhost" || name.endsWith(".localhost") || !/^([a-z0-9_-]+\.)*[a-z0-9_-]+$/.test(name)) throw new UserError("invalid", "The address of the proxy needs a name that other devices can find, not a number or localhost.");
    const { current, plain } = address.saved();
    // A proxy speaks plain http to the server, so there only the name and port tell its requests from those of a browser without encryption.
    const isInUse = current && current.way !== "front" && current.url === url.origin;
    const throughProxy = address.fronts().includes(origin);
    if (throughProxy && isPrivateHost(name) && url.port) throw new UserError("invalid", "Open this page at the server's own address first, and not through a proxy. Only there the server can tell whether this port is its own.");
    // Browsers leave the usual port out for http and for https, so those two look the same.
    if (isInUse || (!throughProxy && isPrivateHost(name) && url.port === new URL(origin).port)) {
      throw new UserError("invalid", "The proxy needs a name or a port of its own. With this one, people who use the server without the proxy would be shut out.");
    }
    if (!plain) throw new UserError("conflict", "The proxy reaches this server without encryption. Let the server also answer without encryption first.");
    return { proposed: { url: url.origin, way: "front", step: "check", checks: [] } };
  },
  look: async () => undefined,
  remove: async () => undefined,
});

/** The address the check came from, when it may be the proxy's. */
function proxyFor(s: Services, address: Address, caller: Caller): string | null {
  const { current, proposed } = address.saved();
  const from = proposed?.way === "front" ? proposed.seenFrom : undefined;
  // Once a proxy is trusted, the address is what the proxy says, so it can be that of the phone.
  if (!from || current?.proxy || caller.address === undefined) return null;
  // With Docker everybody can come from one gateway. To trust that would let anybody at home forge an address.
  const signedInFrom = s.accounts.sessions(caller.user.id, caller.sessionId).find((session) => session.current)?.address;
  return [caller.address, signedInFrom].includes(from) ? null : from;
}

function statusOf(s: Services, address: Address, caller: Caller): AddressStatus {
  const { current, proposed, plain } = address.saved();
  return {
    here: { url: caller.origin, secure: caller.origin.startsWith("https:") },
    current: current && {
      url: current.url, way: current.way, until: current.certificate === undefined ? null : new X509Certificate(current.certificate).validToDate.toISOString(),
      renewsAt: current.renewsAt ?? null, problem: current.problem ?? "", home: current.home ?? null,
    },
    proposed: proposed && { url: proposed.url, way: proposed.way, step: proposed.step, problem: proposed.problem ?? "", checks: proposed.checks, proxy: proxyFor(s, address, caller) },
    plain, fixedByEnvironment: !s.config.homeNetwork, terms: current?.terms ?? proposed?.terms ?? null, fingerprint: proposed?.fingerprint ?? current?.fingerprint ?? null,
  };
}

export function addressHandlers(address: Address, checks: Checks, ways: Ways): Handlers {
  const workOf = (way: AddressWay): WayWork => {
    const work = ways[way] as WayWork | undefined;
    if (!work) throw new UserError("unavailable", "This version cannot do this yet.");
    return work;
  };
  /** What is the same for every change: who may make it, and that there is something to change. */
  const change = <M extends "address.propose" | "address.startCheck" | "address.use" | "address.setHome" | "address.renew" | "address.remove" | "address.setPlain">(run: Handler<M>["run"]): Handler<M> => ({
    administrator: true, sensitive: true,
    run: (params, caller, s) => {
      if (!s.config.homeNetwork) throw new UserError("refused", "This address is set where the container is started.");
      return run(params, caller, s);
    },
  });
  const audit = (s: Services, { user }: Caller, action: string, detail: string) => s.accounts.audit(user.username, action, detail);
  const inBackground = (s: Services, work: Promise<void>) => { work.catch((error: unknown) => s.config.log(`Address: ${String(error)}`)); };

  /** Whether the server's own network knows the name. It is only shown, because a private network may give it to a phone and not to the server. */
  const lookUp = async (s: Services, { at, url }: ProposedAddress) => {
    const isOffline = readServerSettings(s.db).offline;
    const isFound = !isOffline && (await s.network.lookup(new URL(url).hostname.replace(/^\[|\]$/g, ""))).length > 0;
    address.note(at, (proposed) => ({
      checks: [
        isOffline ? { id: "lookup", ok: null, problem: "Offline mode is on, so the server did not look the name up." }
          : { id: "lookup", ok: isFound, problem: isFound ? "" : 'Your router may hide names that point into your home. Allow this name in it. In a FRITZ!Box: "Home Network, Network, Network Settings, DNS rebind protection."' },
        ...proposed.checks.filter(({ id }) => id !== "lookup"),
      ],
    }));
  };

  return {
    "address.status": { administrator: true, run: (_p, caller, s) => statusOf(s, address, caller) },
    "address.propose": change(async (input, caller, s) => {
      const work = workOf(input.way);
      const { proposed, secrets = {} } = await work.propose(input, caller);
      await address.change(() => {
        checks.forget();
        address.keepNext(secrets);
        return { proposed: { ...proposed, at: Date.now() } };
      });
      audit(s, caller, "began to try an address", `${proposed.url}, ${proposed.way}`);
      inBackground(s, work.look());
      return statusOf(s, address, caller);
    }),
    "address.startCheck": change((_p, caller, s) => {
      const { proposed } = address.saved();
      if (proposed?.step !== "check") throw new UserError("conflict", "There is no address to check yet.");
      const { token, expiresAt } = checks.make();
      // What a browser found with the link before says nothing about this one.
      address.note(proposed.at, () => ({ checks: [] }));
      audit(s, caller, "made a link to check an address", proposed.url);
      inBackground(s, lookUp(s, proposed));
      // Behind the # it stands in no proxy's log.
      return { link: `${proposed.url}/#/address-check/${token}`, expiresAt };
    }),
    "address.use": change(async ({ trustProxy }, caller, s) => {
      let used = "";
      await address.change(({ proposed }) => {
        if (!proposed) throw new UserError("conflict", "There is no address to use yet.");
        if (proposed.step !== "check" || !needed.every((id) => proposed.checks.some((check) => check.id === id && check.ok))) throw new UserError("conflict", "The check of this address has not passed yet. Open its link on your phone first.");
        const proxy = trustProxy ? proxyFor(s, address, caller) : null;
        if (trustProxy && !proxy) throw new UserError("invalid", "The server cannot tell the proxy's address from that of other people, so it cannot trust it.");
        const { at: _at, step: _step, checks: _checks, seenFrom: _seenFrom, ...current } = proposed;
        checks.forget();
        address.takeNext();
        used = `${current.url}, ${current.way}${proxy ? `, trusting the proxy ${proxy}` : ""}`;
        // The new address has to prove itself before the plain one can be switched off again.
        return { current: { ...current, ...(proxy ? { proxy } : {}) }, proposed: null, plain: true };
      });
      audit(s, caller, "changed the address in use", used);
      return statusOf(s, address, caller);
    }),
    "address.setHome": change(async ({ home: text }, caller, s) => {
      const { current } = address.saved();
      if (current?.way !== "name") throw new UserError("conflict", "Only a name that this server looks after can be pointed somewhere else.");
      const work = workOf("name");
      const home = homeAddress(text);
      await address.change((state) => (state.current?.url === current.url ? { current: { ...state.current, home, next: 0 } } : {}));
      audit(s, caller, "pointed the address somewhere else", `${current.url} to ${home}`);
      await work.look();
      return statusOf(s, address, caller);
    }),
    "address.renew": change(async (_p, caller, s) => {
      const { current } = address.saved();
      if (!current || current.way === "front") throw new UserError("conflict", "This server has no certificate of its own that could be renewed.");
      const work = workOf(current.way);
      audit(s, caller, "asked for a new certificate for the address", current.url);
      await work.look(true);
      return statusOf(s, address, caller);
    }),
    "address.remove": change(async (_p, caller, s) => {
      const { current, proposed } = address.saved();
      if (proposed) {
        await address.change(() => { checks.forget(); address.keepNext({}); return { proposed: null }; });
        audit(s, caller, "gave up an address that was being tried", proposed.url);
        return statusOf(s, address, caller);
      }
      if (!current) throw new UserError("conflict", "There is no address to remove.");
      address.removeLater(removedAfter, () => inBackground(s, ways[current.way]?.remove() ?? Promise.resolve()));
      audit(s, caller, "removed the address", current.url);
      return { ...statusOf(s, address, caller), current: null, plain: true, terms: null, fingerprint: null };
    }),
    "address.setPlain": change(async ({ allowed }, caller, s) => {
      await address.change(({ current, proposed }) => {
        if (allowed) return { plain: true };
        if (!current) throw new UserError("conflict", "There is no address with encryption yet, so nobody could reach this server any more.");
        if (current.way === "front") throw new UserError("refused", "The proxy needs this. Close the port at the machine instead.");
        if (proposed?.way === "front") throw new UserError("conflict", "The proxy that is being tried needs this. Finish that or give it up first.");
        if (caller.origin !== new URL(current.url).origin) throw new UserError("refused", `Open ${current.url} first, and switch it off there. That shows that the address works for you.`);
        return { plain: false };
      });
      audit(s, caller, allowed ? "let the address also answer without encryption" : "stopped the address from answering without encryption", address.saved().current?.url ?? "");
      return statusOf(s, address, caller);
    }),
  };
}
