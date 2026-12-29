import type { FactoryLine, OrderLog, WorkOrder } from "@newharness/protocol";
import { groupOrders } from "../factory/groups.ts";
import type { BriefDraft } from "../factory/brief-draft.ts";
import { RequestError } from "../protocol-client.ts";
import { attempt, call, explain } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** One work order that is open on a page of its own. `problem`: why it cannot be shown. */
type Opened = { id: string; order: WorkOrder | null; log: OrderLog[]; problem: string | null };
type FactoryState = { lines: FactoryLine[] | null; orders: WorkOrder[] | null; opened: Opened | null };
const empty: FactoryState = { lines: null, orders: null, opened: null };
export const factory = createStore<FactoryState>(empty);
/** Briefs that somebody is changing, by order. They outlast an event, a lost connection and a look at another page. */
export const briefDrafts = createStore<Record<string, BriefDraft>>({});
onLeft(() => { factory.set(empty); briefDrafts.set({}); });

async function loadOpened(): Promise<void> {
  const id = factory.get().opened?.id;
  if (id === undefined) return;
  const put = (found: Partial<Opened>): void => factory.set((state) => (state.opened?.id === id ? { ...state, opened: { ...state.opened, problem: null, ...found } } : state));
  try { put(await call("factory.order", { id })); } catch (error) {
    // One that was deleted somewhere else cannot be acted on any more, so nothing of it stays.
    put({ ...(error instanceof RequestError && error.code === "not-found" && { order: null, log: [] }), problem: explain(error) });
  }
}
async function loadAll(): Promise<void> {
  const [lines, orders] = await Promise.all([call("factory.lines", {}), call("factory.orders", {}), loadOpened()]);
  factory.set((state) => ({ ...state, lines, orders }));
}

/** One look at a time, however many events arrive, and once more when something changed meanwhile. */
let looking: Promise<void> | null = null;
let again = false;
export function loadFactory(): Promise<void> {
  again = true;
  looking ??= (async () => { try { while (again) { again = false; await loadAll(); } } finally { looking = null; } })();
  return looking;
}
onPushed((event) => {
  // The next event or the next connection asks again.
  if (event.type === "factory.changed") void attempt(loadFactory, () => undefined);
});

/** Shows one order until the page is left. Gives what ends that. */
export function openOrder(id: string): () => void {
  factory.set((state) => ({ ...state, opened: { id, order: state.orders?.find((order) => order.id === id) ?? null, log: [], problem: null } }));
  void loadOpened();
  return () => factory.set((state) => (state.opened?.id === id ? { ...state, opened: null } : state));
}

const put = <T extends { id: string; version: number }>(list: T[] | null, next: T): T[] => {
  const known = list ?? [], before = known.find(({ id }) => id === next.id);
  return !before ? [...known, next] : before.version > next.version ? known : known.map((each) => (each === before ? next : each));
};
export const putLine = (line: FactoryLine): void => factory.set((state) => ({ ...state, lines: put(state.lines, line) }));
export const dropLine = (id: string): void => factory.set((state) => ({ ...state, lines: state.lines?.filter((line) => line.id !== id) ?? null, orders: state.orders?.filter(({ lineId }) => lineId !== id) ?? null }));
export const putOrder = (order: WorkOrder): void => factory.set((state) => {
  const { opened } = state, isNewer = opened?.id === order.id && (opened.order?.version ?? 0) <= order.version;
  return { ...state, orders: put(state.orders, order), opened: isNewer ? { ...opened, order } : opened };
});
export const dropOrder = (id: string): void => factory.set((state) => ({ ...state, orders: state.orders?.filter((order) => order.id !== id) ?? null }));

export const useLine = (id: string | null | undefined): FactoryLine | null => useStore(factory, ({ lines }) => lines?.find((line) => line.id === id) ?? null);
/** How many work orders need the person. */
export const useFactoryWaits = (): number => useStore(factory, ({ orders }) => (orders ? groupOrders(orders).needsYou.length : 0));
