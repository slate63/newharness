import type { Connector, MethodName, Params, PendingRequest, Result, Service } from "@newharness/protocol";
import { nearestNames } from "@newharness/runtime";
import type { z } from "zod";
import { UserError } from "../errors.ts";
import type { Caller, Services } from "../server/services.ts";
import { quoted } from "./words.ts";

/** Every method the built-in tools may use. What is not here cannot be reached through the assistant, whatever a tool does. */
export const readMethods = ["server.info", "setup.status", "settings.get", "account.storage", "server.settings", "models.connections", "models.roles", "connectors.list", "connectors.services", "projects.list", "workspaces.list", "jobs.list", "schedules.list", "skills.list"] as const satisfies readonly MethodName[];
export const changeMethods = ["settings.update", "server.updateSettings", "models.saveConnection", "models.deleteConnection", "models.probe", "models.setRoles", "connectors.save", "connectors.enable", "connectors.addService", "skills.update", "projects.create", "workspaces.create", "jobs.create", "schedules.save"] as const satisfies readonly MethodName[];
export type ReadMethod = (typeof readMethods)[number];
export type ChangeMethod = (typeof changeMethods)[number];

/** What a tool works with: the person it works for, and the way to ask the server something as that person. */
export type Desk = { caller: Caller; services: Services; read: <M extends ReadMethod>(method: M, params?: Params<M>) => Promise<Result<M>> };

type Card = Extract<PendingRequest, { kind: "change" }>;
export type ChangeLine = Card["lines"][number];
export type ChangeCall = {
  method: ChangeMethod; params: Record<string, unknown>;
  /** Adds what the person typed into the card. */
  withSecrets?: (values: Record<string, string>) => Record<string, unknown>;
  /** The item it is about is the one the first call made. */
  aboutFirst?: boolean;
};
/** One change, worked out in full before the person sees it. `calls` are made exactly as they are here, or not at all. */
export type Plan = {
  title: string; lines: ChangeLine[]; calls: ChangeCall[]; secrets?: Card["secrets"]; note?: string; destructive?: boolean; everyone?: boolean;
  /** What the assistant is told afterwards. */
  done: (results: unknown[]) => string | Said;
};
/** What a tool answers. `foreign` marks text that somebody other than the person or this app wrote. */
export type Said = { text: string; foreign?: boolean };
/** A refusal that quotes such text. */
export class ForeignError extends UserError {}

type Shared = { name: string; description: string; administrator?: boolean; parameters: z.ZodObject };
export type ReadTool = Shared & { kind: "read"; run: (args: never, desk: Desk) => Promise<Said> };
/** Gives the plan, or a sentence when there is nothing to change. */
export type ChangeTool = Shared & { kind: "change"; plan: (args: never, desk: Desk) => Promise<Plan | string> };
export type BuiltInTool = ReadTool | ChangeTool;

/** Ties a tool's argument type to its schema. */
export const readTool = <S extends z.ZodObject>(tool: Omit<ReadTool, "kind" | "parameters" | "run"> & { parameters: S; run: (args: z.output<S>, desk: Desk) => ReturnType<ReadTool["run"]> }): ReadTool => ({ ...tool, kind: "read" }) as unknown as ReadTool;
export const changeTool = <S extends z.ZodObject>(tool: Omit<ChangeTool, "kind" | "parameters" | "plan"> & { parameters: S; plan: (args: z.output<S>, desk: Desk) => ReturnType<ChangeTool["plan"]> }): ChangeTool => ({ ...tool, kind: "change" }) as unknown as ChangeTool;

/** Whether an MCP server is off because something speaks against it, and not because somebody switched it off. Its problem says what. */
export const isHeld = ({ state, problem }: Pick<Connector, "state" | "problem">): boolean => state === "off" && problem !== "";

/** How the assistant can connect a ready-made service: by a sign-in afterwards, with a key typed into the card, or with nothing. Everything else needs steps on the screen. */
export const quickWay = ({ kind, asksAddress, ways }: Service): Service["ways"][number] | undefined => (kind === "account" || asksAddress ? undefined : ways.find(({ way }) => way === "register" || way === "key" || way === "none"));
/** Said when nothing is offered. It does not tell which services are known but were not tried yet. */
export const noServices = "There is no ready-made service to choose on this server yet. A service can still be connected by the address of its MCP server, which it gives in its own help pages. Ask the user for that address, then use add_mcp_server.";

/** Finds what the model means by an id, a name, or a part of a name that fits only one. */
export function pick<T extends { id: string; name: string }>(list: readonly T[], wanted: string, what: string): T {
  const text = wanted.trim().toLowerCase();
  const exact = list.filter((entry) => entry.id === wanted.trim() || entry.name.toLowerCase() === text);
  const found = exact.length ? exact : list.filter((entry) => text !== "" && entry.name.toLowerCase().includes(text));
  if (found.length === 1) return found[0] as T;
  if (found.length > 1) throw new UserError("invalid", `More than one ${what} fits ${quoted(wanted)}. Use the id: ${found.slice(0, 8).map((entry) => `${quoted(entry.name)} is ${entry.id}`).join(", ")}.`);
  if (!list.length) throw new UserError("not-found", `There is no ${what} yet.`);
  throw new UserError("not-found", `There is no ${what} ${quoted(wanted)}. There is: ${nearestNames(wanted, list.map((entry) => entry.name), 8).map((name) => quoted(name)).join(", ")}.`);
}
