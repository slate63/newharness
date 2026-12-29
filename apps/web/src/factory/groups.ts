import type { OrderLog, OrderState, WorkOrder } from "@newharness/protocol";

export type OrderGroups = { needsYou: WorkOrder[]; working: WorkOrder[]; waiting: WorkOrder[]; done: WorkOrder[] };

const doneForMs = 7 * 24 * 60 * 60_000;
const decides: readonly OrderState[] = ["approve", "ready", "stopped"];
const ended: readonly OrderState[] = ["turned-down", "merged"];

/** The orders of a line as the board shows them: the oldest first, and of those that are done the newest, for seven days. */
export function groupOrders(orders: readonly WorkOrder[], now = new Date()): OrderGroups {
  const groups: OrderGroups = { needsYou: [], working: [], waiting: [], done: [] };
  for (const order of orders.toSorted((a, b) => a.number - b.number)) {
    const { state, asks, changedAt } = order;
    if (ended.includes(state)) { if (now.getTime() - Date.parse(changedAt) < doneForMs) groups.done.unshift(order); }
    // What holds it up is said above those that wait. It is tried again by itself, and there is nothing to decide about this order.
    else if (state === "waiting") groups.waiting.push(order);
    else if (asks !== null || decides.includes(state)) groups.needsYou.push(order);
    else groups.working.push(order);
  }
  return groups;
}

const steps = ["brief", "approve", "waiting", "reproduce", "repair", "clean", "ready"] as const satisfies readonly OrderState[];
export type Step = (typeof steps)[number];
const isStep = (state: OrderState): state is Step => (steps as readonly OrderState[]).includes(state);

/** The way of an order. `ended`: it was stopped or turned down there. `ms`: all the time it spent there, until now for the step it is at. */
export function stepsOf({ state }: Pick<WorkOrder, "state">, log: readonly OrderLog[], now = new Date()): { step: Step; stands: "done" | "now" | "ended" | "next"; ms: number }[] {
  const spent = new Map<OrderState, number>();
  for (const [index, entry] of log.entries()) {
    const until = Date.parse(log[index + 1]?.at ?? now.toISOString());
    spent.set(entry.state, (spent.get(entry.state) ?? 0) + Math.max(0, until - Date.parse(entry.at)));
  }
  const last = isStep(state) ? state : log.findLast((entry) => isStep(entry.state))?.state, reached = steps.findIndex((step) => step === last);
  return steps.map((step, index) => ({ step, stands: index < reached ? "done" : index > reached ? "next" : isStep(state) ? "now" : "ended", ms: spent.get(step) ?? 0 }));
}
