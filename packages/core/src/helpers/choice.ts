import type { ModelRef, ReasoningEffort } from "@newharness/protocol";
import type { Connections } from "../models/connections.ts";
import { type HelperKind, helperNames } from "./kinds.ts";

/** What a file names for a helper. Files written for other tools name things this app does not have, so nothing here refuses. */

/** Without `model` the helper takes that of the work. `problem` is for the report, when the one that was named cannot be used. */
export type ModelChoice = { model?: ModelRef; problem?: string };

/** `inherit` or nothing, `main`, `utility`, or `<connection>/<model>` with the connection's name or id. A model's own name may hold slashes. */
export function chooseModel(connections: Connections, userId: string, named: string): ModelChoice {
  const name = named.trim();
  const wanted = name.toLowerCase();
  if (!wanted || wanted === "inherit") return {};
  // Only what this person may use is on the list.
  const usable = connections.list(userId).filter((connection) => connection.enabled);
  if (wanted === "main" || wanted === "utility") {
    const model = wanted === "main" ? connections.defaultModel(userId) : connections.roles().utility;
    if (model && usable.some((connection) => connection.id === model.connectionId)) return { model };
  }
  for (const connection of usable) {
    const start = [connection.name, connection.id].map((each) => `${each.toLowerCase()}/`).find((each) => wanted.startsWith(each));
    const model = start && connection.models.find((each) => each.id === name.slice(start.length) && each.purpose === "chat" && !each.hidden);
    if (model) return { model: { connectionId: connection.id, model: model.id } };
  }
  return { problem: `Used the main model, because ${name.replace(/\s+/g, " ").slice(0, 100)} is not available.` };
}

/** Undefined for a word that is no effort: the helper then takes that of the work. */
export function chooseEffort(named: string): ReasoningEffort | undefined {
  const wanted = named.trim().toLowerCase();
  const words: Record<string, ReasoningEffort> = { off: "off", low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };
  return Object.hasOwn(words, wanted) ? words[wanted] : undefined;
}

/** The kind of helper for a skill that runs apart. */
export function chooseKind(named: string): HelperKind {
  const wanted = named.trim().toLowerCase();
  if (wanted === "explore" || wanted === "plan") return "scout";
  return helperNames.find((name) => name === wanted) ?? "builder";
}
