import type { OrderState, WorkOrder } from "@newharness/protocol";

/** What may follow each state. `review`, `open` and `merged` are not reached yet. */
const next: Readonly<Record<OrderState, readonly OrderState[]>> = {
  brief: ["approve", "stopped", "turned-down"],
  approve: ["waiting", "turned-down"],
  waiting: ["reproduce", "stopped", "turned-down"],
  reproduce: ["repair", "stopped", "turned-down"],
  repair: ["clean", "stopped", "turned-down"],
  clean: ["ready", "repair", "stopped", "turned-down"],
  review: [],
  // It stops when its copy is gone.
  ready: ["stopped", "turned-down"],
  open: [],
  merged: [],
  "turned-down": [],
  stopped: ["turned-down"],
};
export const mayFollow = (from: OrderState, to: OrderState): boolean => next[from].includes(to);

/** The states in which a step works in the copy. */
export const steps: readonly OrderState[] = ["reproduce", "repair", "clean"];
/** A step is at work in its copy. One that asks something holds up nobody. */
export const isBuilding = ({ state, asks }: Pick<WorkOrder, "state" | "asks">): boolean => asks === null && steps.includes(state);
/** Nothing follows any more. A stopped order has not ended: it keeps its copy until the person turns it down. */
export const hasEnded = (state: OrderState): boolean => state === "merged" || state === "turned-down";
