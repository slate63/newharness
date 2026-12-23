import type { Database } from "../storage/database.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";

/** How an https address comes about: with a name and a certificate the server gets itself, by a proxy in front, or with an authority of one's own. */
export type AddressWay = "name" | "front" | "own";
export type SavedAddress = {
  /** Such as `https://ada.duckdns.org:8080`. */
  url: string;
  way: AddressWay;
  /** The certificate and those that signed it. Its key is the server's secret `address-key`. A proxy in front has its own. */
  certificate?: string;
};
export type AddressState = {
  current: SavedAddress | null;
  /** One that is still being set up. The one in use goes on working meanwhile. */
  proposed: SavedAddress | null;
  /** Whether the server also answers without encryption. */
  plain: boolean;
};

/** Read at every request, and only ever changed below, so it is kept. */
const known = new WeakMap<Database, AddressState>();
/** What was set on the page "Address". A server whose address is set where it is started does not look at it. */
export function readAddress(db: Database): AddressState {
  const kept = known.get(db);
  if (kept) return kept;
  const state: AddressState = { current: null, proposed: null, plain: true, ...readServerValue<Partial<AddressState>>(db, "address", {}) };
  known.set(db, state);
  return state;
}
/** The network helper hears of it with `Address.apply`. */
export function writeAddress(db: Database, change: Partial<AddressState>): AddressState {
  const next = { ...readAddress(db), ...change };
  writeServerValue(db, "address", next);
  known.set(db, next);
  return next;
}
