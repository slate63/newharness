import type { AddressCheck, AddressStatus, AddressWay, NameService } from "@newharness/protocol";
import type { Database } from "../storage/database.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";
import type { Order } from "./acme.ts";

/** How far the work for a certificate has come. It is saved after every step, so that it goes on after a restart. */
export type CertificateWork = {
  order?: Order;
  /** What stands at the name service now as a proof. */
  written?: string;
  /** How often the authority looked for the present proof in vain. */
  looks: number;
  /** Since when the authority has been looking, while it has not decided. */
  askedAt?: number;
};
export type SavedAddress = {
  /** Such as `https://ada.duckdns.org:8080`. */
  url: string;
  way: AddressWay;
  /** The certificate and those that signed it. Its key is the server's secret `address-key`. A proxy in front has its own. */
  certificate?: string;
  /** The private address the name leads to. */
  home?: string;
  /** The administrator lets this address say where requests came from. */
  proxy?: string;
  renewsAt?: string;
  problem?: string;
  /** Where the terms stand that were accepted for it. */
  terms?: string;
  /** Of one's own authority: its certificate, the SHA-256 of that, what it signed for, and all it signed, the first to be used first. Its key is gone. */
  authority?: string;
  fingerprint?: string;
  names?: string[];
  certificates?: string[];
  /** Who keeps the name, and the private address it was last told. */
  service?: NameService;
  pointed?: string;
  work?: CertificateWork;
  /** Before this time, in milliseconds, nobody is asked anything. */
  next?: number;
  /** When administrators were last told that the certificate could not be renewed, in milliseconds. */
  toldAt?: number;
};
export type ProposedAddress = SavedAddress & {
  /** When it was proposed, in milliseconds. */
  at: number;
  step: NonNullable<AddressStatus["proposed"]>["step"];
  checks: AddressCheck[];
  /** Where the last check came from. */
  seenFrom?: string;
};
/** How long an address is tried. After that it counts as gone, also before it is taken off the record. */
export const triedFor = 24 * 3600_000;
export const isOver = ({ at }: ProposedAddress): boolean => Date.now() >= at + triedFor;
export type AddressState = {
  current: SavedAddress | null;
  /** One that is still being set up. The one in use goes on working meanwhile. */
  proposed: ProposedAddress | null;
  /** Whether the server also answers without encryption. */
  plain: boolean;
};

/** Read at every request, and only ever changed below, so it is kept. */
const known = new WeakMap<Database, AddressState>();
/** What was set on the page "Address", also a proposal whose time is over. A server whose address is set where it is started does not look at it. */
export function readAddress(db: Database): AddressState {
  const kept = known.get(db);
  if (kept) return kept;
  const state: AddressState = { current: null, proposed: null, plain: true, ...readServerValue<Partial<AddressState>>(db, "address", {}) };
  known.set(db, state);
  return state;
}
/** Only the record. `Address.change` also tells the network helper, and puts everything back when that refuses. */
export function writeAddress(db: Database, change: Partial<AddressState>): AddressState {
  const next = { ...readAddress(db), ...change };
  writeServerValue(db, "address", next);
  known.set(db, next);
  return next;
}
