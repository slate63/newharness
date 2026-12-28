import type { WorkOrder } from "@newharness/protocol";
import { strings } from "../strings.ts";

const { row } = strings.factory;
/** How often the model may try to show the bug, and to repair it. */
export const mostTries = { reproduce: 2, repair: 3 } as const;
/** An order counts the tries that are over. */
export const tryNow = ({ state, try: over }: WorkOrder): number => Math.min(over + 1, state === "reproduce" ? mostTries.reproduce : mostTries.repair);

/** Where an order stands, in a few words. */
export function standOf(order: WorkOrder): string {
  const { state, asks, conversationId } = order;
  if (state === "waiting") return row.waiting;
  if (asks) return row[asks.kind];
  switch (state) {
    case "brief": return conversationId === null ? row.briefWaits : row.brief;
    case "reproduce": case "repair": return row[state](tryNow(order), mostTries[state]);
    case "review": case "open": return row.other;
    default: return row[state];
  }
}
/** What the server says a workspace is busy with while a line is tried, and while programs check an order in its copy. */
export const tryingChecks = "trying the checks", checkingOrder = "checking a work order";
/** The name that the server gives the run of one test file alone. */
export const aloneName = (file: string): string => `Tests of ${file}`;
