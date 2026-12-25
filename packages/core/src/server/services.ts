import type { DiskUse, UpdateCheck } from "./upkeep.ts";
import type { ConnectionRecord, Purpose } from "@newharness/nethelper";
import type { Fetch } from "@newharness/runtime";
import type { HostFunction, KeyAccess, MethodName, ParsedParams, Result, ServerSettings, User } from "@newharness/protocol";
import type { SandboxStatus } from "../workspace/sandbox-status.ts";
import type { Accounts } from "../accounts/accounts.ts";
import type { CoreConfig } from "../config.ts";
import type { Engine } from "../conversation/engine.ts";
import type { Connections } from "../models/connections.ts";
import type { Database } from "../storage/database.ts";
import type { SecretStore } from "../storage/secrets.ts";
import type { HelperBoards } from "../helpers/board.ts";
import type { Bus } from "../users/bus.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { Skills } from "../skills/service.ts";
import type { Attachments } from "../attachments/attachments.ts";
import type { Memories } from "../memory/memories.ts";
import type { Connectors } from "../connectors/manager.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { PanelFrames } from "../panel/frames.ts";
import type { Panel } from "../panel/panel.ts";
import type { Projects } from "../projects/projects.ts";
import type { WorkspaceManager } from "../workspace/manager.ts";
import type { Workspaces } from "../workspace/registry.ts";
import type { NetworkPolicy } from "./network.ts";
import type { Origins } from "../web/origin.ts";
import type { Tickets } from "./tickets.ts";

/** Everything a request handler may use. */
export type Services = {
  config: CoreConfig; db: Database; secrets: SecretStore; accounts: Accounts; spaces: UserSpaces; bus: Bus; engine: Engine; connections: Connections;
  network: NetworkPolicy; tickets: Tickets; sandbox: () => SandboxStatus; workspaces: Workspaces; skills: Skills; projects: Projects; memories: Memories; attachments: Attachments; panel: Panel; connectors: Connectors; workspaceManager: WorkspaceManager; jobs: Jobs;
  helperBoards: HelperBoards;
  /** The frames of the side panel. */
  frames: PanelFrames;
  /** The way out for one purpose and person. The network helper allows only the hosts that purpose has. */
  fetchFor: (purpose: Purpose, userId: string) => Fetch;
  /** Administrators may let things reach any host; members only what is on the administrator's list: for this port, or without one for the usual two. */
  mayReach: (userId: string, host: string, port?: number) => boolean;
  /** Whether a feature brought text into the conversation that the person did not write. A feature that fails to answer counts as one that did. */
  outsideText: (space: UserSpace, conversationId: string) => boolean;
  /** What features say the conversation holds of the person's own, private things. A feature that fails to answer is named instead. */
  privateText: (space: UserSpace, conversationId: string) => string[];
  /** Tells open browsers about the task list and background commands. */
  sendWork: (space: UserSpace, conversationId: string) => void;
  workspaceExists: (space: UserSpace, id: string) => boolean;
  workspaceName: (space: UserSpace, id: string | null) => string; features: Set<string>;
  /** Adds a line to the connection log for a connection that another computer made. */
  logConnection: (entry: ConnectionRecord) => void;
  /** Writes what the connection log still has waiting. */
  writeLog: () => void;
  settings: () => ServerSettings; disk: DiskUse; updates: UpdateCheck; logLines: string[];
  /** Each removes one feature's data for a person who deletes everything. */
  removers: ((userId: string) => void | Promise<void>)[];
};

/**
 * How someone is asking: with a browser's session, with an API key, or through the assistant they are talking to. `confirmed` means
 * they gave their password for this one change. Rules can depend on it, and a new way of asking gets its own kind here and in `dispatch.ts`.
 */
export type AskedBy = { kind: "session" } | { kind: "key"; id: string; access: KeyAccess } | { kind: "assistant"; confirmed: boolean };
/** Who is asking. Built only from a live session or key, never from the request itself. `sessionId` is empty without a session. */
export type Caller = { user: User; sessionId: string; by: AskedBy; space: UserSpace; open: Set<string>; browser: string; /** Where a browser asks from. */ address?: string } & Origins;

export type Handler<M extends MethodName> = {
  administrator?: boolean;
  /** Needs the password again, always or for some parameters. */
  sensitive?: boolean | ((params: ParsedParams<M>, caller: Caller, services: Services) => boolean);
  run: (params: ParsedParams<M>, caller: Caller, services: Services) => Result<M> | Promise<Result<M>>;
};
export type Handlers = { [M in MethodName]?: Handler<M> };

const native = "The desktop app will offer this. A browser cannot.";
export const hostFunctions: HostFunction[] = [
  { name: "pick-folder", available: true, via: "browser", reason: "" }, { name: "pick-file", available: true, via: "browser", reason: "" },
  { name: "save-file", available: true, via: "browser", reason: "" }, { name: "notify", available: true, via: "browser", reason: "" },
  { name: "open-browser", available: true, via: "browser", reason: "" }, { name: "open-in-app", available: false, via: "none", reason: native },
  { name: "link-folder", available: false, via: "none", reason: native },
];
