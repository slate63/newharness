import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { Purpose } from "@newharness/nethelper";
import type { KeyAccess } from "@newharness/protocol";
import type { ZodType } from "zod";
import type { EngineHooks } from "./conversation/engine.ts";
import type { StoredConversation } from "./conversation/store.ts";
import type { Route } from "./server/http.ts";
import type { Handlers, Services } from "./server/services.ts";
import type { FindSource } from "./tools/find.ts";
import type { ToolContext, ToolOutput } from "./tools/tool.ts";
import type { UserSpace } from "./users/space.ts";

/** A kind of `find`. Without `offered` it is there in every conversation. */
export type OfferedFind = FindSource & { offered?: (space: UserSpace, conversation: StoredConversation) => boolean };
/**
 * Paths that `read` takes and that are no folder, such as `/web/3`. `takes` says whether an address is this feature's. `describe` is added to what
 * the model is told of `read`; an empty one adds nothing. `read` returns the whole text, and the tool numbers it and gives it out in parts.
 * With a `source` each part is marked as text from outside. An answer with `ok: false` is passed on as it is.
 */
export type ReadAddress = {
  takes: (path: string) => boolean; describe: string; offered?: OfferedFind["offered"];
  read: (path: string, context: ToolContext) => Promise<ToolOutput & { source?: { name: string; facts?: Record<string, string> } }>;
};
/**
 * Hooks of a feature run after the core's own. A list is added to theirs, and what `describeReply` returns is joined, so each feature gives fields
 * of its own. Of several the first refusal of `beforeTool` and the first `goOn` of `atEnd` count, and all that `afterTool` adds. `waiting` only listens: its answer is not used. Only the feature `starts` may give `unattended`. An error is logged and stops
 * neither the reply nor the other features, except in `beforeTool`: there it refuses the call, because a lock that breaks must not open.
 */
export type FeatureHooks = Partial<Pick<EngineHooks, "prefixParts" | "background" | "afterTools" | "describeReply" | "beforeTurn" | "atTurn" | "recorded" | "waiting" | "settled" | "unattended" | "atMessage" | "beforeTool" | "afterTool" | "atEnd">>;

/** Takes a WebSocket upgrade below a path of its own. Returns false when the path is not its own. Nothing was checked before: neither the session nor where the page came from. */
export type Upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
/** An upload that takes an API key too, with what the description of the interface says of it. The route itself is one of `routes`. */
export type UploadRoute = { path: string; id: string; result: ZodType; text: string; query: string[]; access: KeyAccess };

/** What one part of the app adds to the core. */
export type Feature = {
  handlers?: Handlers;
  routes?: Route[];
  upgrades?: Upgrade[];
  uploads?: UploadRoute[];
  finds?: OfferedFind[];
  reads?: ReadAddress[];
  hosts?: { purpose: Purpose; list: () => string[]; /** Private hosts that count for this purpose alone. */ private?: () => string[] }[];
  hooks?: FeatureHooks;
  /** Whether this feature brought text into the conversation that the person did not write. */
  outsideText?: (space: UserSpace, conversationId: string) => boolean;
  /** Names of what in the conversation is the person's own and private. */
  privateText?: (space: UserSpace, conversationId: string) => string[];
  start?: () => void | Promise<void>;
  /** Once at the start and then every day. */
  upkeep?: () => void | Promise<void>;
  /** Removes everything this feature keeps for a person who deletes everything. */
  remove?: (userId: string) => void | Promise<void>;
  close?: () => void | Promise<void>;
};
/**
 * `create` starts nothing and opens nothing: that happens in `start`. Settings are read when the feature acts, because they can change while the
 * server runs. The feature modules are listed in `features.ts`.
 */
export type FeatureModule = { name: string; create: (services: Services) => Feature };
