import type { Offer, Params, Result } from "@newharness/protocol";
import { useEffect } from "react";
import { attempt, call } from "./calls.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** Helpers and skills that people here offer to others, the person's own among them. Null until a screen asked for them. */
export const offers = createStore<Offer[] | null>(null);
onLeft(() => offers.set(null));

let asked = 0;
async function loadOffers(): Promise<void> {
  const turn = ++asked;
  const list = await call("offers.list", {});
  if (turn === asked) offers.set(list);
}
onPushed((event) => {
  if (event.type === "offers.changed" && offers.get()) void attempt(loadOffers);
});
/** Asks for them when the screen opens. */
export function useLoadedOffers(): void {
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => { if (online) void attempt(loadOffers); }, [online]);
}
export const useOffers = (kind: Offer["kind"]): Offer[] => useStore(offers)?.filter((offer) => offer.kind === kind) ?? [];

export type ReadOffer = Result<"offers.read">;
export const readOffer = (id: string): Promise<ReadOffer> => call("offers.read", { id });
export const saveOffer = (given: Params<"offers.save">): Promise<Offer> => call("offers.save", given);
export const withdrawOffer = async (id: string): Promise<void> => { await call("offers.withdraw", { id }); };
export const addOffer = async (id: string, hash: string): Promise<void> => { await call("offers.add", { id, hash }); };
