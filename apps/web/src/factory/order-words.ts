import { mostTries, type WorkOrder } from "@newharness/protocol";
import { strings } from "../strings.ts";

const { row } = strings.factory;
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
