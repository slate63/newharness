import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auth, type CallToolResult, Client, discoverOAuthServerInfo, extractWWWAuthenticateParams, InsufficientScopeError, LATEST_PROTOCOL_VERSION, OAuthError, OAuthErrorCode, type OAuthDiscoveryState, type ReadResourceResult, SSEClientTransport, StreamableHTTPClientTransport, type Tool as McpTool, type Transport, UnauthorizedError } from "@modelcontextprotocol/client";
import { type AccountTransport, accountHosts, type Connector, type ConnectorCall, type ConnectorTransport, isServerOf, serverNames, serverSlug as slug, type ToolSetting } from "@newharness/protocol";
import type { Fetch } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import type { Database, Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { type SecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { Agreements } from "../agreements/agreements.ts";
import { safeTransport } from "../agreements/workspace-servers.ts";
import type { StoredConversation } from "../conversation/store.ts";
import type { AccountDefinition, AccountServers } from "../personal/account-server.ts";
import { checkAccount, checkFurtherHosts, checkLink, isFingerprint, needsPassword } from "../personal/account-rules.ts";
import type { Answer, Ask, ToolContext } from "../tools/tool.ts";
import { quoteOutside } from "../conversation/source.ts";
import { type BuiltInServer, builtInId, builtInName, isBuiltInName } from "../built-in/server.ts";
import type { SandboxEgress } from "../workspace/egress.ts";
import { installCommand, installPackage, npmProgram, packageHosts, type ProgramFolders, programHome, startProgram } from "../workspace/programs.ts";
import type { SandboxStatus } from "../workspace/sandbox-status.ts";
import { expand, hostAndPort, namesWorkspace, packageRunner, portOf } from "./config.ts";
import { pluginRoots } from "./plugin-roots.ts";
import { ConnectorSignIn, documentAddress, returnAddress, scopeNames, sendsCodeInTheClear, type SignInStart, type WayBack, wayBack } from "./sign-in.ts";
import { limited } from "./answer-size.ts";
import type { GivingPlace } from "./give-files.ts";
import { allowedTool, ConnectionHistory, toolHash } from "./history.ts";
import { resourceName } from "./results.ts";
import { suggestedHosts } from "../market/picked.ts";
import { services, type Upload } from "./services.ts";
import { ComputerAway, type RunnerPrograms, type RunnerTransport } from "./runner-transport.ts";
import { ProgramTransport } from "./transport.ts";

const callLimit = 300_000;
const startLimit = 45_000;
/** Between a server's word that its tools changed and reading them, so that one that says so all the time is not asked all the time. */
const rereadDelay = 1000;
/** How long a server has to agree to say when its tools change. */
const listenLimit = 8000;
/** As long as a timer can be. A card waits for the person, not for the clock. */
const longestWait = 2 ** 31 - 1;
/** Of one resource. */
const mostParts = 10;
/** How long a service has to end an access. After that it is forgotten here without its word. */
const endLimit = 10_000;
/** How long one file may take to a service. */
const uploadLimit = 600_000;
/** How long a sign-in that was started can be finished. */
const signInLimit = 15 * 60_000;
const signInUnknown = () => new UserError("refused", "This sign-in was not started here, or took too long. Start it again from the MCP server's page.");
/** The value that holds the secret belonging to a client ID. */
export const appSecret = "client_secret";
/** Where a program runs, unless the person chose one of their computers. */
const onServer = "server";
/** How often a program is started again by itself while its computer comes and goes, and how long after. */
const mostReturns = 5, returnDelay = 1000;

/** What named a server, when the person did not add it themselves. `shown` is what they read when they agreed to it. */
export type ConnectorSource = { kind: "workspace" | "plugin"; id: string; key: string; shown: string; /** Of the entry that it was saved from, where that is kept. */ hash?: string };
/** A plugin that brought a server: what it is called, and where programs see its files. */
export type PluginPlace = { name: string; host: string; inside: string };
/** Saved once, by whoever added it. `wanted` names the values each user must give. */
type Stored = { name: string; transport: ConnectorTransport; sharedCredential: boolean; bundleId: string | null; wanted: { name: string; required: boolean }[]; source?: ConnectorSource | null; /** The entry of the list of services it was added from. */ serviceId?: string };
/** One person's choices. */
type Choices = { enabled: boolean; alwaysLoad: boolean; /** Whether the model is shown the pictures that its tools return. */ pictures: boolean; consent: string; hosts: string[]; workspaces: string[]; tools: Record<string, ToolSetting>; signedIn: boolean; /** Since when. */ signedInAt?: string;
  /** The permissions chosen at the last sign-in. */
  scopes: string[];
  /** Those among them that the service asked for only later, by refusing something. */
  added: string[];
  /** Names in `tools` that were allowed before the tools themselves were known. They are agreed to as they are when the server is first ready. */
  waiting: string[];
  /** When its address last became that of another service. */
  movedAt?: string;
  /** Where a program runs: on the server, or on the computer with this id. Part of what is agreed to. */
  runsOn: string };
type Definition = { id: string; version: number; scope: "shared" | "personal"; stored: Stored };
type Defined = Definition & { /** Counts how often this person's address of it has changed since the server started. */ moves: number };
type Live = {
  state: Connector["state"]; problem: string; log: string[]; wantsHost: string; wantsScope: string | undefined; client?: Client; tools: McpTool[]; prompts: Connector["prompts"]; protocol: string; hasResources: boolean;
  starting?: Promise<void>; ask?: ((request: Ask) => Promise<Answer>) | undefined; turn: Promise<unknown>; generation: number;
  /** Ends the requests that wait for an answer. */
  waiting: Set<AbortController>;
  /** The server said that its tools changed, or could not have said so, and they were not read again yet. */
  stale: boolean; /** It no longer says when they change. */ deaf: boolean; rereading?: Promise<void> | undefined; rereadTimer?: NodeJS.Timeout | undefined;
  /** It does not run because its computer is not connected. */
  away: boolean; /** How often it was started again without a word from the computer. */ returns: number;
};
/** How a call came about, for the list of what a server was used for. Without a conversation it is not written down. */
export type CallNote = { conversationId: string | null; asked: boolean };
export type FoundTool = { connector: string; connectorId: string; tool: McpTool; setting: ToolSetting; /** It was allowed, and is another tool since. */ changed: boolean; /** It cannot be allowed. */ alwaysAsks: boolean; /** It puts up a card of its own each time, so no other comes before it. */ asksItself?: boolean; full: string; /** One of this app's own tools, which asks for itself. */ builtIn: boolean; /** How its service gets a file for it. */ upload?: Upload; /** Its server is one that the file of a workspace named. */ ofWorkspace: boolean };

/** A server can say that a tool is only for pages it brings along, which this app does not show. Such a tool is not for the model. */
export function forModel({ _meta: meta }: McpTool): boolean {
  const visibility = (meta?.ui as { visibility?: unknown } | null | undefined)?.visibility;
  return !Array.isArray(visibility) || visibility.includes("model");
}
/** Its tools may be others than those that were read last, also while it is being asked for them: how long that takes is up to the server. */
const isUnsure = ({ stale, rereading }: Live): boolean => stale || rereading !== undefined;

/** The service refused a call because the sign-in lacks a permission. The words are for the model. */
export class PermissionMissing extends Error {}
/** Something speaks against using this server now. The words are for the person and for the model. */
export class ServerHeld extends UserError { constructor(problem: string) { super("refused", problem); } }
/** The service does not take this person's sign-in any more. The message is for the person, `forModel` for the model. */
export class SignInLapsed extends UserError {
  readonly forModel: string;
  /** Whether this person can sign in, and not only the administrator, for everyone. */
  readonly isTheirs: boolean;
  constructor(name: string, isTheirs: boolean, again: boolean) {
    const what = `sign in to ${name}${again ? " again" : ""}`;
    super("refused", isTheirs ? `${what.replace("s", "S")}, on the page of this MCP server.` : `The administrator has to ${what}.`);
    this.forModel = isTheirs ? `The user has to ${what}. Tell them; do not try again.` : `The administrator has to ${what}. Tell the user; do not try again.`;
    this.isTheirs = isTheirs;
  }
}
/** The tool is no longer the one that was looked up, or that the person was asked about. Nothing was sent. The words are for the model. */
export class ToolChanged extends UserError {
  constructor(full: string) { super("conflict", `The tool ${full} has changed since it was looked up, so it was not called. Get it again with find, kind tools.`); }
}
class HostNeeded extends Error { readonly host: string; constructor(host: string) { super(`It needs to reach ${host}.`); this.host = host; } }
/** What a connection to a program on another computer speaks over. The client forgets it when it closes. */
const roads = new WeakMap<Client, RunnerTransport>();
/** Whether a program ended because the connection to its computer did. */
const lostWith = (client: Client): boolean => roads.get(client)?.lost === true;
/** Reads the marker itself, so there is no separate check that could go out of date. */
function isInstalled(marker: string): boolean {
  try { readFileSync(marker); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
/** `Basic ${name}:${key}` in a header is sent the way such a pair travels, so that a person never has to encode theirs. */
function basic(header: string, values: Record<string, string>): string | undefined {
  const pair = /^Basic (\$\{\w+\}:\$\{\w+\})$/.exec(header)?.[1];
  return pair && `Basic ${Buffer.from(expand(pair, values)).toString("base64")}`;
}
export { slug };
const noChoices: Choices = { enabled: false, alwaysLoad: false, pictures: true, consent: "", hosts: [], workspaces: [], tools: {}, signedIn: false, scopes: [], added: [], waiting: [], runsOn: onServer };

/** How a server is reached or started, as a person may read it. Of one they did not write themselves, without the secrets its file holds. */
const shownTransport = ({ source, transport }: Stored): ConnectorTransport => (source && transport.type !== "account" ? safeTransport(transport) : transport);
/** The workspace a server belongs to, if it does. */
const workspaceOf = ({ source }: Stored): string | null => (source?.kind === "workspace" ? source.id : null);

/** The plugin that brought a server, if one did. */
const pluginOf = ({ source }: Stored): string | null => (source?.kind === "plugin" ? source.id : null);
/** Names that a place fills at each start, so nobody is asked for them. */
const isFilled = (source: Stored["source"], name: string): boolean => (source?.kind === "workspace" ? namesWorkspace(name) : source?.kind === "plugin" && pluginRoots.includes(name));

const passwordName = "password", linkName = "calendar_link";
/** The secrets of an account: its password, and the address of a calendar that is only a link. */
const accountSecrets = (transport: AccountTransport): string[] => [...(needsPassword(transport) ? [passwordName] : []), ...(transport.calendar?.link ? [linkName] : [])];
const accountsOnlyFromList = () => new UserError("refused", "Add accounts from the list of services.");

/** What stands for values in an address. */
const placeholder = /\$\{([A-Za-z_][\w.]*)(?::-([^}]*))?\}/g;
/** The service a definition belongs to, whatever the values in its address are: scheme, host and port. */
function serviceOf({ transport }: Pick<Stored, "transport">): string {
  if (transport.type === "account") return ["an account", transport.user, ...accountHosts(transport)].join("\n");
  if (transport.type !== "remote") return "a program";
  const text = transport.url.replace(placeholder, (whole) => `v${Buffer.from(whole).toString("hex")}`);
  return URL.canParse(text) ? new URL(text).origin : text;
}
/** Where one person's connection goes. Nothing while a value is missing, because it goes nowhere then. */
function addressOf({ transport }: Stored, values: Record<string, string>): { service: string; full: string } | undefined {
  if (transport.type !== "remote") return { service: serviceOf({ transport }), full: "" };
  const text = expand(transport.url, values);
  if ([...transport.url.matchAll(placeholder)].some(([, name, fallback]) => !values[name as string] && fallback === undefined) || !URL.canParse(text)) return undefined;
  const url = new URL(text);
  url.hash = "";
  return { service: url.origin, full: url.href };
}

export type ConnectorServices = {
  server: Database; userDb: (userId: string) => Database; userFolder: (userId: string) => string; dataDir: string; secrets: SecretStore; origin: string;
  egress: SandboxEgress; sandbox: () => SandboxStatus; fetchFor: (userId: string) => Fetch; applyNetwork: () => Promise<void>;
  /** Hosts this person may let something reach: anything for an administrator, else the administrator's list. Without a port, the usual ones of the web count. */
  mayReach: (userId: string, host: string, port?: number) => boolean;
  /** This app's own MCP server. Left out where there is none. */
  builtIn?: BuiltInServer;
  workspaceMount: (userId: string, workspaceId: string) => { host: string; inside: string } | undefined;
  changed: (userId: string | null) => void; audit: (userId: string, action: string, detail: string) => void; log: (line: string) => void;
};

/** What features give the connectors, once they are built. */
export type ConnectorParts = {
  /** Whether something on the internet could read a page of this server. */
  reach: () => "home" | "public";
  isAdministrator: (userId: string) => boolean;
  /** Whether a tool of this entry of the list of services asks each time, whatever the person wants. */
  alwaysAsks: (serviceId: string | undefined, tool: string) => boolean;
  /** What speaks to the accounts of people. */
  accounts?: Pick<AccountServers, "connect" | "open" | "asksItself" | "close">;
  /** Everyone with an account, also a disabled one. */
  people: () => string[];
  /** What runs programs on the computers of people. */
  runners?: RunnerPrograms;
};

/** Runs connectors on the server: one connection, one process and one set of secrets per person, even for a shared one. */
export class Connectors {
  readonly #s: ConnectorServices;
  readonly #live = new Map<string, Live>();
  readonly #signIns = new Map<string, { userId: string; connectorId: string; provider: ConnectorSignIn; scopes: string[] | undefined; added: string[]; expires: number }>();
  readonly #moves = new Map<string, number>();
  readonly #parts: ConnectorParts = { reach: () => "home", isAdministrator: () => false, alwaysAsks: () => false, people: () => [] };
  /** Servers that were left out of the open hosts because something spoke against them. */
  readonly #closed = new Set<string>();
  /** Connections, by person and server, that nothing may use because their access is being ended. */
  readonly #ending = new Set<string>();
  /** Hosts that are being told so. */
  readonly #told = new Map<object, string[]>();
  /**
   * Why a server that has a source must not be used now, or undefined. Asked wherever one is described or used. Until a feature sets it,
   * none is used.
   */
  sourceProblem: (userId: string, source: ConnectorSource) => string | undefined = () => "It cannot be checked yet.";
  /** Whether all that speaks against a server of a plugin is that this person has not agreed to it as it is now. */
  sourceAwaits: (userId: string, source: ConnectorSource) => boolean = () => false;
  /** Told when a person agrees on the page of a server that something else named. Asked before it starts, and throws to refuse. */
  sourceAgreed: (userId: string, source: ConnectorSource) => void = () => {};
  /** A plugin of this person, while it is installed. Set by the feature for plugins. */
  pluginPlace: (userId: string, pluginId: string) => PluginPlace | undefined = () => undefined;
  constructor(services: ConnectorServices) { this.#s = services; }
  equip(parts: Partial<ConnectorParts>): void { Object.assign(this.#parts, parts); }

  // Definitions and choices

  #defined(userId: string): Defined[] {
    const read = (rows: Row[], scope: Defined["scope"]) => rows.map((row) => ({ id: String(row.id), version: Number(row.version), scope, stored: JSON.parse(String(row.body)) as Stored, moves: this.#movesOf(userId, String(row.id)) }));
    return [...read(this.#s.server.all("SELECT * FROM connectors ORDER BY id"), "shared"), ...read(this.#s.userDb(userId).all("SELECT * FROM connectors ORDER BY id"), "personal")];
  }
  #movesOf(userId: string, id: string): number { return this.#moves.get(`${userId}:${id}`) ?? 0; }
  #get(userId: string, id: string): Defined {
    if (id === builtInId && this.#s.builtIn) throw new UserError("refused", "This MCP server is part of NewHarness. You can switch it off, but not change or remove it.");
    const found = this.#defined(userId).find((entry) => entry.id === id);
    if (!found) throw notFound("MCP server");
    return found;
  }
  #choices(userId: string, id: string): Choices {
    const row = this.#s.userDb(userId).get("SELECT body FROM connector_choices WHERE connector_id = ?", id);
    const saved = row ? (JSON.parse(String(row.body)) as Partial<Choices>) : {};
    // What was allowed before the tools themselves were kept in mind waits like what was allowed ahead.
    const waiting = saved.waiting ?? Object.entries(saved.tools ?? {}).flatMap(([name, setting]) => (setting === "allow" ? [name] : []));
    return { ...noChoices, enabled: id === builtInId, ...saved, waiting };
  }
  #choose(userId: string, id: string, change: Partial<Choices>): void {
    this.#s.userDb(userId).run("INSERT INTO connector_choices VALUES (?, ?) ON CONFLICT(connector_id) DO UPDATE SET body = excluded.body", id, JSON.stringify({ ...this.#choices(userId, id), ...change }));
  }
  #alwaysAsks({ serviceId, transport }: Stored, tool: string): boolean { return this.#parts.alwaysAsks(serviceId, tool) || (transport.type === "account" && this.#parts.accounts?.asksItself(tool) === true); }
  #agreements(userId: string): Agreements { return new Agreements(this.#s.userDb(userId)); }
  /** What holds for a tool now. "Allow" is for exactly the tool that was allowed. */
  #settingOf(userId: string, { id, stored }: Definition, { tools }: Choices, tool: McpTool): Pick<FoundTool, "setting" | "changed" | "alwaysAsks"> {
    const { name } = tool;
    // The server chooses the name, and it can be one that every object has, such as `constructor`.
    const chosen = Object.hasOwn(tools, name) ? (tools[name] as ToolSetting) : "ask";
    const alwaysAsks = this.#alwaysAsks(stored, name);
    if (chosen !== "allow") return { setting: chosen, changed: false, alwaysAsks };
    const changed = !alwaysAsks && !this.#agreements(userId).agreed(allowedTool, `${id}/${name}`, toolHash(tool));
    return { setting: changed || alwaysAsks ? "ask" : "allow", changed, alwaysAsks };
  }
  /** Agrees, once, to what was allowed before the tools were known. A name that no tool has now would otherwise allow one that comes later. */
  #settleWaiting(userId: string, id: string, found: readonly McpTool[]): void {
    const { waiting, tools } = this.#choices(userId, id);
    if (!waiting.length) return;
    const allowed = waiting.filter((name) => Object.hasOwn(tools, name) && tools[name] === "allow");
    const missing = allowed.filter((name) => !found.some((tool) => tool.name === name));
    for (const name of allowed) { const tool = found.find((each) => each.name === name); if (tool) this.#agreements(userId).agree(allowedTool, `${id}/${name}`, toolHash(tool)); }
    this.#choose(userId, id, { waiting: [], tools: Object.fromEntries(Object.entries(tools).filter(([name]) => !missing.includes(name))) });
  }
  /** Why it must not be used now. What cannot be checked is not used. */
  #held(userId: string, { stored: { source } }: Definition): string | undefined {
    if (!source) return undefined;
    try { return this.sourceProblem(userId, source); } catch (error) {
      this.#s.log(`Check of an MCP server: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      return "It cannot be checked now.";
    }
  }
  /** Before every use: refuses one that is held, and stops it if it still runs. */
  async #mayUse(userId: string, connector: Definition): Promise<void> {
    if (this.#ending.has(`${userId}:${connector.id}`)) throw new UserError("unavailable", `The access to ${connector.stored.name} is being ended.`);
    const problem = this.#held(userId, connector);
    if (problem !== undefined) { await this.#stopHeld(userId, [connector]); throw new ServerHeld(problem); }
    if (this.#closed.delete(`${userId}:${connector.id}`)) await this.#s.applyNetwork();
  }
  async #stopHeld(userId: string, connectors: readonly Definition[]): Promise<void> {
    const running = connectors.filter(({ id }) => { const { state, starting } = this.#state(userId, id); return state !== "off" || starting !== undefined; });
    if (!running.length) return;
    for (const { id } of running) await this.#stop(`${userId}:${id}`);
    await this.#s.applyNetwork();
    this.#s.changed(userId);
  }
  /** What the servers are called that a conversation of this workspace has. */
  #names(userId: string, defined: readonly Defined[], workspaceId: string | null | undefined): Map<string, string> {
    return serverNames([...defined.map(({ id, stored }) => ({ id, name: stored.name, workspaceId: workspaceOf(stored), plugin: pluginOf(stored) === null ? undefined : { id: pluginOf(stored) as string } })), ...(this.#s.builtIn ? [{ id: builtInId, name: builtInName }] : [])], workspaceId);
  }
  /** A shared credential is the server's; every other value is the person's own. */
  #owner(userId: string, connector: Definition): string { return connector.scope === "shared" && connector.stored.sharedCredential ? SERVER_OWNER : userId; }
  #values(userId: string, connector: Definition): Record<string, string> {
    const read = (owner: string) => JSON.parse(this.#s.secrets.get(owner, `connector:${connector.id}:values`) ?? "{}") as Record<string, string>;
    const own = read(this.#owner(userId, connector));
    if (connector.scope !== "shared") return own;
    // Whoever runs a computer can read what is sent there, so what the administrator gave for this server goes nowhere else for the others.
    if (this.#computerOf(userId, connector) !== undefined && !this.#parts.isAdministrator(userId)) return connector.stored.sharedCredential ? {} : own;
    const common = read(SERVER_OWNER);
    return { ...common, ...own, ...(this.#hasAppSecret(connector.stored) && { [appSecret]: common[appSecret] ?? "" }) };
  }
  #hasAppSecret({ transport }: Stored): boolean { return transport.type === "remote" && transport.clientSecret === true; }
  #needed(stored: Stored): { name: string; required: boolean }[] {
    if (stored.transport.type === "account") return accountSecrets(stored.transport).map((name) => ({ name, required: true }));
    const named = stored.transport.type === "program" ? stored.transport.secretEnvironment : stored.transport.secretHeaders;
    const own = [...new Set([...named, ...(this.#hasAppSecret(stored) ? [appSecret] : [])])];
    // The path of its workspace is filled in at each start, so nobody is asked for it.
    return [...own.map((name) => ({ name, required: true })), ...stored.wanted.filter((entry) => !own.includes(entry.name))].filter(({ name }) => !isFilled(stored.source, name));
  }
  #missing(userId: string, connector: Defined): string[] {
    const values = this.#values(userId, connector);
    // The app at the service is the administrator's, so nobody else can know its secret.
    const notTheirs = connector.scope === "shared" && this.#hasAppSecret(connector.stored) && !this.#parts.isAdministrator(userId);
    return this.#needed(connector.stored).filter((entry) => entry.required && !values[entry.name] && !(notTheirs && entry.name === appSecret)).map((entry) => entry.name);
  }
  /** The computer this person chose for it, or undefined when it runs on the server. One that is gone is still named, so that nothing runs here instead. */
  #computerOf(userId: string, { id, stored }: Definition): string | undefined {
    if (stored.transport.type !== "program") return undefined;
    const { runsOn } = this.#choices(userId, id);
    return runsOn === onServer ? undefined : runsOn;
  }
  /** The exact thing agreed to, with the place where it runs. Any change to it means asking again. */
  #consentText(userId: string, connector: Definition): string {
    const computer = this.#computerOf(userId, connector);
    const what = this.#whatRuns(connector);
    return computer === undefined ? what : `It runs on ${this.#parts.runners?.computer(userId, computer)?.name ?? "a computer that is gone"}. Its keys are sent there.\n${what}`;
  }
  #whatRuns({ stored }: Definition): string {
    const transport = shownTransport(stored);
    if (stored.source?.kind === "plugin") return stored.source.shown;
    // The person did not write this address, so all of it counts.
    if (transport.type === "remote") return stored.source ? transport.url : new URL(transport.url).host;
    if (transport.type === "account") return accountHosts(transport).join("\n");
    const { command, args, environment } = transport;
    return [...Object.entries(environment).map(([name, value]) => `${name}=${value}`), command, ...args].map((part) => (/^[\w@%+=:,./${}-]+$/.test(part) ? part : JSON.stringify(part))).join(" ");
  }

  #state(userId: string, id: string): Live {
    const key = `${userId}:${id}`;
    let live = this.#live.get(key);
    if (!live) this.#live.set(key, (live = { state: "off", problem: "", log: [], wantsHost: "", wantsScope: undefined, tools: [], prompts: [], protocol: "", hasResources: false, turn: Promise.resolve(), generation: 0, waiting: new Set(), stale: false, deaf: false, away: false, returns: 0 }));
    return live;
  }
  describe(userId: string, id: string): Connector { return id === builtInId && this.#s.builtIn ? this.#describeBuiltIn(userId, this.#s.builtIn) : this.#withUse(userId, this.#describe(userId, this.#get(userId, id))); }
  #withUse(userId: string, connector: Connector): Connector { return { ...connector, lastUsedAt: this.#history(userId).lastUsed(connector.id) }; }
  /** Always there, on until somebody switches it off. */
  #describeBuiltIn(userId: string, builtIn: BuiltInServer): Connector {
    const { enabled: wanted, alwaysLoad } = this.#choices(userId, builtInId);
    const live = this.#state(userId, builtInId);
    const enabled = wanted && builtIn.allowed();
    return {
      id: builtInId, version: 1, name: builtInName, scope: "shared", transport: { type: "built-in" }, sharedCredential: false, enabled, alwaysLoad, state: !enabled ? "off" : live.state === "off" ? "starting" : live.state,
      problem: builtIn.allowed() ? live.problem : "The administrator has switched this off for everyone.", consent: "", missingValues: [], hosts: [], workspaces: [], wantsHost: "", signedIn: false,
      tools: enabled ? this.#builtInTools(userId, builtIn, live).map((tool) => ({ name: tool.name, description: tool.description ?? "", setting: builtIn.setting(tool.name) })) : [], prompts: [], protocol: "", log: [],
    };
  }
  #builtInTools(userId: string, builtIn: BuiltInServer, live: Live): McpTool[] { return live.tools.filter((tool) => builtIn.offers(userId, tool.name)); }
  #describe(userId: string, connector: Defined): Connector {
    const choices = this.#choices(userId, connector.id);
    const live = this.#state(userId, connector.id);
    const missing = this.#missing(userId, connector);
    const consent = this.#consentText(userId, connector);
    const held = this.#held(userId, connector);
    const awaits = held !== undefined && connector.stored.source?.kind === "plugin" && this.sourceAwaits(userId, connector.stored.source);
    const enabled = choices.enabled && (held === undefined || awaits);
    const pluginId = pluginOf(connector.stored);
    const workspaceId = workspaceOf(connector.stored);
    const service = services.find(({ id }) => id === connector.stored.serviceId);
    const quiet = service?.quietTools ?? [];
    const state = !enabled ? "off" : missing.length ? "needs-values" : awaits || choices.consent !== consent ? "needs-consent" : live.state === "off" ? "starting" : live.state;
    return {
      id: connector.id, version: connector.version, name: connector.stored.name, scope: connector.scope, transport: shownTransport(connector.stored), sharedCredential: connector.stored.sharedCredential, enabled, alwaysLoad: choices.alwaysLoad, pictures: choices.pictures, ...(workspaceId !== null && { workspaceId }), ...(connector.stored.transport.type === "program" && { runsOn: choices.runsOn }), ...(pluginId !== null && { plugin: { id: pluginId, name: this.pluginPlace(userId, pluginId)?.name ?? "" } }), ...(connector.stored.serviceId !== undefined && { serviceId: connector.stored.serviceId }), ...(service && { serviceName: service.name, ...(service.manageUrl && { manageUrl: service.manageUrl }) }),
      state, problem: awaits ? "" : held ?? live.problem, consent, missingValues: missing, hosts: choices.hosts, ...(connector.stored.transport.type === "program" && { suggestedHosts: suggestedHosts(connector.stored.transport) }), workspaces: choices.workspaces, wantsHost: live.wantsHost, ...(live.wantsScope !== undefined && { wantsScope: live.wantsScope }), signedIn: choices.signedIn,
      ...(choices.signedIn && { ...(choices.signedInAt !== undefined && { signedInAt: choices.signedInAt }), grantedScopes: this.#scopesInUse(userId, connector) }),
      tools: held === undefined ? live.tools.map((tool) => {
        const { setting, changed, alwaysAsks } = this.#settingOf(userId, connector, choices, tool);
        // What an MCP server says of itself does not count. The tools of an account are this app's own.
        const looks = connector.stored.transport.type === "account" ? tool.annotations?.readOnlyHint === true : quiet.includes(tool.name);
        return { name: tool.name, description: tool.description ?? "", setting, looks, asks: alwaysAsks ? "always" as const : "setting" as const, changed, hash: toolHash(tool), ...(!forModel(tool) && { forModel: false }) };
      }) : [], prompts: held === undefined ? live.prompts : [], protocol: live.protocol, log: live.log.slice(-200),
    };
  }
  list(userId: string): Connector[] { return [...this.#defined(userId).map((connector) => this.#withUse(userId, this.#describe(userId, connector))), ...(this.#s.builtIn ? [this.#describeBuiltIn(userId, this.#s.builtIn)] : [])]; }
  /** What a server reported, without this person's saved values should they be quoted in it. */
  withoutSecrets(userId: string, id: string, text: string): string { return this.#hiding(userId, this.#get(userId, id))(text); }
  /** The values are those of now, which are also those that a program is started with. */
  #hiding(userId: string, connector: Definition): (text: string) => string {
    const { transport } = connector.stored;
    const values = this.#values(userId, connector);
    const pairs = transport.type === "remote" ? Object.values(transport.headers).flatMap((header) => basic(header, values)?.slice("Basic ".length) ?? []) : [];
    return (text) => [...pairs, ...Object.values(values)].reduce((clean, value) => (value.length > 3 ? clean.replaceAll(value, "[hidden]") : clean), text);
  }

  async save(userId: string, input: { id?: string | undefined; name: string; scope: "shared" | "personal"; transport: ConnectorTransport; sharedCredential?: boolean | undefined; bundleId?: string | null | undefined; values?: Record<string, string> | undefined; wanted?: Stored["wanted"]; /** Never from outside: only the server itself says that something else named this one. */ source?: Stored["source"]; /** Never from outside either. */ serviceId?: string }): Promise<Connector> {
    const existing = input.id ? this.#get(userId, input.id) : undefined;
    // Only what the server itself adds from its list has the name of a service.
    if ([input.transport, existing?.stored.transport].some((each) => each?.type === "account") && (input.serviceId === undefined || (existing && existing.stored.transport.type !== input.transport.type))) throw accountsOnlyFromList();
    if (input.transport.type === "account") {
      if (input.scope === "shared") throw new UserError("invalid", "An account is always yours alone.");
      checkAccount(input.transport);
      if (input.transport.certificate !== null && !isFingerprint(input.transport.certificate)) throw new UserError("invalid", "That is not the SHA-256 of a certificate.");
      if (input.values?.[linkName] !== undefined) checkLink(input.transport, input.values[linkName]);
    }
    if (existing && existing.scope !== input.scope) throw new UserError("invalid", "An MCP server cannot change between shared and personal. Add a new one.");
    if (this.#s.builtIn && isBuiltInName(input.name)) throw new UserError("conflict", "That name belongs to the MCP server built into NewHarness. Choose another.");
    // `/helper:` starts a helper. One that has the name already keeps it.
    if (slug(input.name) === "helper" && (!existing || slug(existing.stored.name) !== "helper")) throw new UserError("conflict", "The name helper is taken by the app. Choose another one.");
    const source = input.source ?? existing?.stored.source ?? null;
    if (source && input.scope === "shared") throw new UserError("invalid", "An MCP server that a workspace's file or a plugin brings belongs to one person.");
    // One that something else named gives way to a name of the person's own, so only its siblings count.
    const isSibling = ({ stored }: Defined) => stored.source?.kind === source?.kind && stored.source?.id === source?.id;
    if (this.#defined(userId).some((entry) => entry.id !== input.id && isSibling(entry) && slug(entry.stored.name) === slug(input.name))) throw new UserError("conflict", "Another MCP server has that name.");
    if (input.transport.type === "remote" && (!URL.canParse(input.transport.url) || !/^https?:$/.test(new URL(input.transport.url).protocol))) throw new UserError("invalid", "That address is not valid. Use something like https://example.com/mcp.");
    // Nothing in an account stands for a value, whatever its user name looks like.
    const text = input.transport.type === "account" ? "" : JSON.stringify(input.transport);
    const named = [...text.matchAll(/\$\{([A-Za-z_]\w*)(:-[^}]*)?\}/g)].map((match) => ({ name: match[1] as string, required: match[2] === undefined })).filter(({ name }) => !isFilled(source, name));
    const wanted = [...(existing?.stored.wanted ?? []).filter((entry) => named.some((other) => other.name === entry.name)), ...named].filter((entry, index, all) => all.findIndex((other) => other.name === entry.name) === index);
    const stored: Stored = { name: input.name, transport: input.transport, sharedCredential: input.scope === "shared" && input.sharedCredential === true, bundleId: input.bundleId ?? existing?.stored.bundleId ?? null, wanted, ...(source && { source }) };
    // At another address it is no longer that service.
    const serviceId = input.serviceId ?? (existing && serviceOf(existing.stored) === serviceOf(stored) ? existing.stored.serviceId : undefined);
    if (serviceId !== undefined) stored.serviceId = serviceId;
    const id = existing?.id ?? newId();
    const connector: Definition = { id, version: 1, scope: input.scope, stored };
    if (existing) this.#leaveOldAddress(userId, existing, connector, input.values);
    const db = input.scope === "shared" ? this.#s.server : this.#s.userDb(userId);
    const body = JSON.stringify(stored);
    db.run("INSERT INTO connectors VALUES (?, 1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = connectors.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(body), now(), body);
    if (existing && source) this.#dropUnwanted(userId, connector);
    if (input.values) this.#saveValues(userId, connector, input.values);
    if (stored.bundleId) this.#adoptBundle(userId, id, stored.bundleId);
    for (const key of [...this.#live.keys()].filter((entry) => entry.endsWith(`:${id}`))) await this.#stop(key);
    this.#s.changed(input.scope === "shared" ? null : userId);
    return this.describe(userId, id);
  }
  /**
   * Another scheme, host or port is another service. It must never get what was given for the one before, so that is deleted for everyone
   * whose address changes, before the change is stored. At another path of the same service only a sign-in that counts for the old
   * path goes. The tools of another service all ask again, whatever was set for those of the one before. `given` are the values that come with the change.
   */
  #leaveOldAddress(userId: string, before: Defined, after: Definition, given: Record<string, string> = {}): void {
    const { id, scope } = before;
    const toAll = serviceOf(before.stored) !== serviceOf(after.stored);
    const people = scope === "shared" ? this.#s.server.all("SELECT id FROM users").map((row) => String(row.id)) : [userId];
    // All of it is worked out before anything goes, because people can share what goes.
    const leaving = people.flatMap((person) => {
      const owners = [this.#owner(person, before), this.#owner(person, after)];
      const from = addressOf(before.stored, this.#values(person, before));
      const to = addressOf(after.stored, { ...this.#values(person, after), ...(owners[1] === this.#owner(userId, after) && given) });
      const everything = toAll || (from !== undefined && from.service !== to?.service);
      if (!everything && (from === undefined || from.full === to?.full)) return [];
      return [{ person, owners, everything, signIn: everything || this.#provider(person, { ...before, moves: this.#movesOf(person, id) }).isForOneAddress }];
    });
    const going: { owner: string; name: "values" | "sign-in" }[] = [];
    if (toAll && scope === "shared") going.push({ owner: SERVER_OWNER, name: "values" }, { owner: SERVER_OWNER, name: "sign-in" });
    for (const { person, owners, everything, signIn } of leaving) {
      // What is still under way for the old address can store nothing from here on.
      this.#moves.set(`${person}:${id}`, this.#movesOf(person, id) + 1);
      for (const [state, entry] of this.#signIns) if (entry.userId === person && entry.connectorId === id) this.#signIns.delete(state);
      if (signIn && this.#s.userDb(person).get("SELECT 1 AS one FROM connector_choices WHERE connector_id = ?", id)) this.#choose(person, id, { signedIn: false, ...(everything && { scopes: [], added: [], tools: {}, waiting: [], movedAt: now() }) });
      if (everything) this.#agreements(person).forgetBelow(allowedTool, `${id}/`);
      for (const owner of everything ? [person, ...owners] : owners) { if (signIn) going.push({ owner, name: "sign-in" }); if (everything) going.push({ owner, name: "values" }); }
    }
    for (const { owner, name } of going) this.#s.secrets.delete(owner, `connector:${id}:${name}`);
  }
  #saveValues(userId: string, connector: Definition, values: Record<string, string>): void {
    const name = `connector:${connector.id}:values`;
    const write = (owner: string, given: Record<string, string>) => {
      if (Object.keys(given).length) this.#s.secrets.set(owner, name, JSON.stringify({ ...(JSON.parse(this.#s.secrets.get(owner, name) ?? "{}") as Record<string, string>), ...given }));
    };
    const { [appSecret]: secret, ...others } = values;
    // Once for everyone, also where each person signs in for themselves.
    const once = secret !== undefined && connector.scope === "shared" && this.#hasAppSecret(connector.stored);
    write(this.#owner(userId, connector), once ? others : values);
    if (once) write(SERVER_OWNER, { [appSecret]: secret });
  }
  /** Deletes the values that nothing in the definition asks for any more. */
  #dropUnwanted(userId: string, connector: Definition): void {
    const [owner, name] = [this.#owner(userId, connector), `connector:${connector.id}:values`];
    const saved = this.#s.secrets.get(owner, name);
    if (!saved) return;
    const wanted = new Set(this.#needed(connector.stored).map((entry) => entry.name));
    this.#s.secrets.set(owner, name, JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(saved) as Record<string, string>).filter(([value]) => wanted.has(value)))));
  }
  /** Where an uploaded bundle waits until its connector is saved. */
  bundleFolder(userId: string, bundleId: string): string { return join(this.#s.dataDir, "bundles", "staged", userId, bundleId); }
  /** What this person's bundles take: the ones waiting and those of their own connectors. */
  bundleFolders(userId: string): string[] {
    return [join(this.#s.dataDir, "bundles", "staged", userId), ...this.#s.userDb(userId).all("SELECT id FROM connectors").map((row) => join(this.#s.dataDir, "bundles", String(row.id)))];
  }
  /** Bundles that were uploaded and never saved go after an hour, or all at once with the account. */
  dropStaged(userId?: string, olderThanMs = 0): void {
    const root = join(this.#s.dataDir, "bundles", "staged");
    for (const owner of userId ? [userId] : existsSync(root) ? readdirSync(root) : []) {
      const folder = join(root, owner);
      for (const name of existsSync(folder) ? readdirSync(folder) : []) if (Date.now() - statSync(join(folder, name)).mtimeMs >= olderThanMs) rmSync(join(folder, name), { recursive: true, force: true });
      if (!olderThanMs) rmSync(folder, { recursive: true, force: true });
    }
  }
  #adoptBundle(userId: string, id: string, bundleId: string): void {
    const staged = this.bundleFolder(userId, bundleId);
    if (!/^\w+$/.test(bundleId) || !existsSync(staged)) return;
    const target = join(this.#s.dataDir, "bundles", id);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(join(target, ".."), { recursive: true });
    renameSync(staged, target);
  }
  async setValues(userId: string, id: string, values: Record<string, string>): Promise<Connector> {
    const connector = this.#get(userId, id);
    const onlyAppSecret = this.#hasAppSecret(connector.stored) && Object.keys(values).join() === appSecret;
    if (connector.scope === "shared" && connector.stored.sharedCredential && !onlyAppSecret) throw new UserError("refused", "The administrator supplies the credential for this MCP server.");
    const { transport } = connector.stored;
    if (transport.type === "account") {
      if (Object.keys(values).some((name) => !accountSecrets(transport).includes(name))) throw new UserError("invalid", "Only the password of an account can be changed. Remove the account and add it again for anything else.");
      if (values[linkName] !== undefined) checkLink(transport, values[linkName]);
    }
    // A value can stand in the address too.
    this.#leaveOldAddress(userId, connector, connector, values);
    this.#saveValues(userId, connector, values);
    return this.restart(userId, id);
  }
  async delete(userId: string, id: string): Promise<void> {
    const connector = this.#get(userId, id);
    const people = connector.scope === "shared" ? this.#everyone(userId) : [userId];
    await this.#endAccess(connector, people, () => {
      for (const person of people) {
        this.#live.delete(`${person}:${id}`);
        this.#s.userDb(person).run("DELETE FROM connector_choices WHERE connector_id = ?", id);
        this.#history(person).forget(id);
        this.#agreements(person).forgetBelow(allowedTool, `${id}/`);
        rmSync(this.#programFolder(person, id), { recursive: true, force: true });
        this.#clearComputers(person, id);
      }
      for (const owner of connector.scope === "shared" ? [...people, SERVER_OWNER] : people) for (const name of ["values", "sign-in"]) this.#s.secrets.delete(owner, `connector:${id}:${name}`);
      rmSync(join(this.#s.dataDir, "bundles", id), { recursive: true, force: true });
      // Last, so that it can be removed again if something of it could not.
      (connector.scope === "shared" ? this.#s.server : this.#s.userDb(userId)).run("DELETE FROM connectors WHERE id = ?", id);
    });
    await this.#s.applyNetwork();
    this.#s.changed(connector.scope === "shared" ? null : userId);
  }
  /** The servers that the file of this workspace named, with what the person agreed to. */
  ofWorkspace(userId: string, workspaceId: string): { id: string; source: ConnectorSource }[] { return this.ofSource(userId, "workspace").filter(({ source }) => source.id === workspaceId); }
  /** All that something of this kind named, with what the person agrees to. */
  ofSource(userId: string, kind: ConnectorSource["kind"]): { id: string; name: string; source: ConnectorSource }[] {
    return this.#defined(userId).flatMap(({ id, stored: { name, source } }) => (source?.kind === kind ? [{ id, name, source }] : []));
  }
  /** Stops the servers of a workspace. They start again when nothing speaks against them. */
  async stopOfWorkspace(userId: string, workspaceId: string): Promise<void> {
    for (const { id } of this.ofWorkspace(userId, workspaceId)) await this.#stop(`${userId}:${id}`);
    this.#s.changed(userId);
    await this.#s.applyNetwork();
  }
  /** Removes the servers of a workspace, with their secrets. */
  async deleteOfWorkspace(userId: string, workspaceId: string): Promise<void> {
    for (const { id } of this.ofWorkspace(userId, workspaceId)) await this.delete(userId, id);
  }
  async enable(userId: string, id: string, enabled: boolean): Promise<Connector> {
    if (enabled && id === builtInId && this.#s.builtIn?.allowed() === false) throw new UserError("refused", "The administrator has switched this off for everyone.");
    this.describe(userId, id);
    this.#choose(userId, id, { enabled });
    if (!enabled) await this.#stop(`${userId}:${id}`);
    await this.#s.applyNetwork();
    if (enabled) this.#begin(userId, id);
    this.#s.changed(userId);
    return this.describe(userId, id);
  }
  async consent(userId: string, id: string, consent: string, hosts: string[] = [], workspaces: string[] = []): Promise<Connector> {
    const connector = this.#get(userId, id);
    if (consent !== this.#consentText(userId, connector)) throw new UserError("conflict", "The MCP server changed since you looked. Read it again before you agree.");
    const { transport } = connector.stored;
    const own = transport.type === "remote" ? new URL(transport.url) : undefined;
    if (workspaces.length && this.#computerOf(userId, connector) !== undefined) throw new UserError("refused", "On another computer an MCP server cannot use workspaces, because their files are here.");
    if (transport.type === "account") checkFurtherHosts(hosts);
    for (const [host, port] of [...[...(transport.type === "account" ? accountHosts(transport) : []), ...hosts].map(hostAndPort), ...(own ? [[own.hostname, portOf(own)] as const] : [])]) if (!this.#s.mayReach(userId, host, port)) throw new UserError("refused", `${host} is not on the administrator's list of hosts. Ask them to add it.`);
    if (connector.stored.source) this.sourceAgreed(userId, connector.stored.source);
    // Another address is another service, where the permissions of the old one mean nothing.
    this.#choose(userId, id, { consent, hosts, workspaces, ...(consent !== this.#choices(userId, id).consent && { scopes: [], added: [] }) });
    return this.restart(userId, id);
  }
  async allowHost(userId: string, id: string, host: string): Promise<Connector> {
    this.#get(userId, id);
    const live = this.#state(userId, id);
    if (live.wantsHost !== host) throw new UserError("conflict", "The MCP server is not asking for that host.");
    if (!this.#s.mayReach(userId, host)) throw new UserError("refused", `${host} is not on the administrator's list of hosts. Ask them to add it.`);
    this.#choose(userId, id, { hosts: [...new Set([...this.#choices(userId, id).hosts, host])] });
    live.wantsHost = "";
    return this.restart(userId, id);
  }
  toolNow(userId: string, id: string, name: string): McpTool | undefined { return this.#state(userId, id).tools.find((each) => each.name === name); }
  /** `shown` is the tool as the person read it. Left out, it is the one there is now. */
  setTool(userId: string, id: string, tool: string, setting: ToolSetting, shown = this.toolNow(userId, id, tool)): Connector {
    const { stored } = this.#get(userId, id);
    if (setting === "allow" && this.#alwaysAsks(stored, tool)) throw new UserError("refused", "This always asks.");
    const { tools, waiting } = this.#choices(userId, id);
    const [agreements, subject] = [this.#agreements(userId), `${id}/${tool}`];
    if (setting !== "allow") agreements.forget(allowedTool, subject);
    else if (shown) agreements.agree(allowedTool, subject, toolHash(shown));
    this.#choose(userId, id, { tools: { ...tools, [tool]: setting }, waiting: setting === "allow" && !shown ? waiting : waiting.filter((name) => name !== tool) });
    this.#s.changed(userId);
    return this.describe(userId, id);
  }
  /** Allows tools of a server that was never ready. Each is agreed to as it is when the server first is; one that is missing then asks. */
  allowOnceReady(userId: string, id: string, names: readonly string[]): void {
    this.#get(userId, id);
    const { tools, waiting } = this.#choices(userId, id);
    this.#choose(userId, id, { tools: { ...tools, ...Object.fromEntries(names.map((name) => [name, "allow" as const])) }, waiting: [...new Set([...waiting, ...names])] });
  }

  // What they were used for

  #history(userId: string): ConnectionHistory { return new ConnectionHistory(this.#s.userDb(userId)); }
  history(userId: string, id: string, before: string | undefined, limit = 50): ConnectorCall[] {
    this.describe(userId, id);
    return this.#history(userId).list(id, before, limit);
  }
  forgetOldCalls(userId: string): void { this.#history(userId).forgetOld(); }
  /** What a server was used for must not decide whether it can be used. */
  #note(userId: string, { connectorId, tool }: FoundTool, { conversationId, asked }: CallNote, at: string, ok: boolean): void {
    try {
      if (conversationId !== null && this.#defined(userId).some(({ id }) => id === connectorId)) this.#history(userId).note({ connectorId, tool: tool.name, conversationId, at, ok, asked });
    } catch (error) { this.#s.log(`History of an MCP server: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
  }

  setAlwaysLoad(userId: string, id: string, alwaysLoad: boolean): Connector { this.describe(userId, id); this.#choose(userId, id, { alwaysLoad }); this.#s.changed(userId); return this.describe(userId, id); }

  setPictures(userId: string, id: string, pictures: boolean): Connector {
    if (id === builtInId) throw new UserError("invalid", "This app's own MCP server returns no pictures.");
    this.describe(userId, id);
    this.#choose(userId, id, { pictures });
    this.#s.changed(userId);
    return this.describe(userId, id);
  }
  /** Whether the model may be shown pictures that this server gave. Not those of a server that was removed, because what was chosen for it is gone too. */
  showsPictures(userId: string, id: string): boolean { return this.#defined(userId).some((each) => each.id === id) && this.#choices(userId, id).pictures; }

  /** Remote hosts each switched-on connector may contact, for the network helper. */
  remoteHosts(userIds: string[]): string[] {
    const hosts = new Set<string>([...this.#told.values()].flat());
    for (const userId of userIds) {
      for (const connector of this.#defined(userId)) {
        if (this.#held(userId, connector) !== undefined) { this.#closed.add(`${userId}:${connector.id}`); continue; }
        const { transport } = connector.stored;
        const choices = this.#choices(userId, connector.id);
        if (transport.type === "program" || !choices.enabled || choices.consent !== this.#consentText(userId, connector)) continue;
        if (transport.type === "account") { for (const entry of this.#accountHosts(transport, choices)) hosts.add(entry); continue; }
        hosts.add(new URL(transport.url).hostname);
        choices.hosts.forEach((host) => hosts.add(host));
      }
    }
    return [...hosts];
  }

  #accountHosts(transport: AccountTransport, { hosts }: Choices): string[] { return [...accountHosts(transport), ...hosts]; }
  /** An account as this person can use it now, with its password. Never for anybody else, and never while it is switched off or not agreed to. */
  account(userId: string, id: string): AccountDefinition {
    const connector = this.#defined(userId).find((each) => each.id === id && each.scope === "personal");
    const transport = connector?.stored.transport;
    if (!connector || transport?.type !== "account") throw new UserError("not-found", "That account is no longer connected.");
    const choices = this.#choices(userId, id);
    if (!choices.enabled || choices.consent !== this.#consentText(userId, connector) || this.#ending.has(`${userId}:${id}`)) throw new UserError("unavailable", "This account is switched off.");
    const { [passwordName]: password = "", [linkName]: calendarLink = "" } = this.#values(userId, connector);
    if (transport.calendar?.link && !calendarLink) throw new UserError("unavailable", "The address of this account's calendar is missing. Enter it on the page of the account.");
    if (!password && needsPassword(transport)) throw new UserError("unavailable", "The password of this account is missing. Enter it on the page of the account.");
    return { transport, password, hosts: this.#accountHosts(transport, choices), ...(transport.calendar?.link && { calendarLink }) };
  }

  // On another computer

  /** Chooses where a program runs. That is part of the agreement, so it waits until the person agreed again. */
  async runOn(userId: string, id: string, deviceId: string | null): Promise<void> {
    const connector = this.#get(userId, id);
    if (connector.stored.transport.type !== "program") throw new UserError("invalid", "Only an MCP server that is a program can run on another computer.");
    if (deviceId !== null) {
      const computer = this.#parts.runners?.computer(userId, deviceId);
      if (!computer) throw notFound("computer");
      const { source, sharedCredential } = connector.stored;
      if (source) throw new UserError("refused", source.kind === "plugin" ? "This MCP server comes from a plugin, whose files are on the server. It runs there." : "This MCP server works in a workspace, whose files are on the server. It runs there.");
      if (sharedCredential && !this.#parts.isAdministrator(userId)) throw new UserError("refused", "This MCP server uses a key of the administrator, which stays on the server.");
      if (!computer.abilities.includes("programs")) throw new UserError("unavailable", `${computer.name} cannot run MCP servers. Update NewHarness there.`);
    }
    const runsOn = deviceId ?? onServer;
    if (runsOn === this.#choices(userId, id).runsOn) return;
    await this.#moveTo(userId, id, runsOn);
  }
  async #moveTo(userId: string, id: string, runsOn: string): Promise<void> {
    // First, so that nothing begins in between.
    this.#choose(userId, id, { runsOn, consent: "", ...(runsOn !== onServer && { workspaces: [] }) });
    this.#clearComputers(userId, id);
    await this.#stop(`${userId}:${id}`);
    this.#state(userId, id).wantsHost = "";
    await this.#s.applyNetwork();
    this.#s.changed(userId);
  }
  /** Nobody waits for it: a computer that is away is told when it is back. */
  #clearComputers(userId: string, id: string): void { void this.#parts.runners?.clear(userId, id).catch((error: unknown) => { this.#s.log(`Files of an MCP server on another computer: ${String(error)}`); }); }
  /** Every program that one of these people has on another computer. */
  #elsewhere(people: readonly string[]): { userId: string; id: string; deviceId: string }[] {
    return people.flatMap((userId) => {
      try { return this.#defined(userId).flatMap((connector) => { const deviceId = this.#computerOf(userId, connector); return deviceId === undefined ? [] : [{ userId, id: connector.id, deviceId }]; }); } catch (error) {
        this.#s.log(`MCP servers of account ${userId}: ${String(error)}`);
        return [];
      }
    });
  }
  /** Programs on a computer that their person may not use any more belong on the server again, once the person agreed to that. */
  computersGone(isGone: (userId: string, deviceId: string) => boolean): void {
    for (const { userId, id, deviceId } of this.#elsewhere(this.#parts.people())) {
      if (isGone(userId, deviceId)) void this.#moveTo(userId, id, onServer).catch((error: unknown) => { this.#s.log(`An MCP server whose computer is gone: ${String(error)}`); });
    }
  }
  /** A computer has connected. What could not run without it begins again. */
  computerBack(deviceId: string): void {
    for (const each of this.#elsewhere(this.#parts.people())) {
      if (each.deviceId !== deviceId) continue;
      const live = this.#live.get(`${each.userId}:${each.id}`);
      if (!live?.away) continue;
      live.returns = 0;
      this.#begin(each.userId, each.id);
    }
  }
  /** All sessions of a person ended. Nothing of theirs goes on on another computer, and nothing of it stays there. */
  leaveComputers(userId: string): void {
    for (const { id } of this.#elsewhere([userId])) {
      this.#clearComputers(userId, id);
      void this.#stop(`${userId}:${id}`).catch((error: unknown) => { this.#s.log(`An MCP server on another computer: ${String(error)}`); });
    }
  }
  /** A program there wanted a host that it was not given. It goes on, and the person is asked. */
  hostRefused(deviceId: string, folderId: string, host: string): void {
    const owner = this.#parts.runners?.ownerOf(deviceId, folderId);
    // The computer chose these words, and they are shown on a card.
    if (!owner || host.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) return;
    const { userId, connectorId: id } = owner;
    const live = this.#live.get(`${userId}:${id}`);
    if (!live || !["starting", "ready"].includes(live.state) || live.wantsHost || this.#choices(userId, id).hosts.includes(host)) return;
    live.wantsHost = host;
    this.#s.changed(userId);
  }
  /** Its computer went away. With a connection that is there again already nobody would say so, so it is tried a few times. */
  #computerLost(userId: string, id: string, live: Live, deviceId: string): void {
    Object.assign(live, { state: "failed", problem: new ComputerAway().message, client: undefined, away: true });
    const { generation } = live;
    if (!this.#parts.runners?.computer(userId, deviceId)?.connected || live.returns >= mostReturns) return;
    live.returns++;
    setTimeout(() => {
      try { if (live.away && live.generation === generation) this.#begin(userId, id); } catch (error) { this.#s.log(`An MCP server on another computer: ${String(error)}`); }
    }, returnDelay * live.returns).unref();
  }
  async #startOnComputer(userId: string, connector: Defined, deviceId: string, live: Live, log: (line: string) => void, set: (change: Partial<Live>) => void, refuse: () => void): Promise<Client> {
    const { runners } = this.#parts;
    const { transport, source, sharedCredential } = connector.stored;
    if (!runners || transport.type !== "program") throw new ComputerAway();
    if (source || (sharedCredential && !this.#parts.isAdministrator(userId))) throw new UserError("refused", "This MCP server can only run on the server.");
    const values = this.#values(userId, connector);
    const command = [transport.command, ...transport.args].map((part) => expand(part, values));
    // Everybody on a computer can see the command lines there.
    if (command.join("\0") !== [transport.command, ...transport.args].map((part) => expand(part, {})).join("\0")) throw new UserError("refused", "Its command holds one of your keys, which others could see on that computer. Give the key in an environment variable instead, or run it on the server.");
    const environment = Object.fromEntries([...Object.entries(transport.environment).map(([name, value]) => [name, expand(value, values)]), ...transport.secretEnvironment.map((name) => [name, values[name] ?? ""])]) as Record<string, string>;
    const run = packageRunner(command[0] ?? "", command.slice(1));
    const own = `${userId}:${connector.id}`;
    for (let earlier = this.#installations.get(own); earlier; earlier = this.#installations.get(own)) { earlier.end.abort(); await earlier.over; }
    refuse();
    const end = new AbortController();
    const over = Promise.withResolvers<void>();
    this.#installations.set(own, { end, over: over.promise });
    const hide = this.#hiding(userId, connector);
    log(`Starting: ${this.#consentText(userId, connector)}`);
    try {
      const program = await runners.start({
        userId, connectorId: connector.id, deviceId, command: run ? run.rest : command, environment, bundle: join(this.#s.dataDir, "bundles", connector.id),
        install: run && { from: run.kind === "npm" ? "npm" : "pypi", name: run.name, program: run.program },
        hosts: this.#choices(userId, connector.id).hosts.filter((host) => this.#s.mayReach(userId, ...hostAndPort(host))),
      }, end.signal, { log: (line) => { log(hide(line)); }, hide, installing: () => { set({ state: "installing" }); this.#s.changed(userId); } });
      try {
        refuse();
        set({ state: "starting" });
        const client = this.#newClient(live, (from) => this.#toolsChanged(userId, connector.id, live, from));
        roads.set(client, program);
        await client.connect(program, { timeout: startLimit });
        return client;
      } catch (error) {
        await program.close();
        throw program.lost ? new ComputerAway() : error;
      }
    } finally { this.#installations.delete(own); over.resolve(); }
  }

  // Running

  async restart(userId: string, id: string): Promise<Connector> {
    await this.#stop(`${userId}:${id}`);
    await this.#s.applyNetwork();
    this.#begin(userId, id);
    this.#s.changed(userId);
    return this.describe(userId, id);
  }
  async #stop(key: string): Promise<void> {
    // Also without a connection here, because other parts of the app use accounts too.
    this.#parts.accounts?.close(...(key.split(":") as [string, string]));
    const live = this.#live.get(key);
    if (!live) return;
    live.generation++;
    this.#installations.get(key)?.end.abort();
    const { client } = live;
    clearTimeout(live.rereadTimer);
    Object.assign(live, { away: false, state: "off", problem: "", wantsScope: undefined, client: undefined, tools: [], prompts: [], starting: undefined, hasResources: false, stale: false, deaf: false, rereading: undefined, rereadTimer: undefined });
    if (this.#s.builtIn && key.endsWith(`:${builtInId}`)) void this.#s.builtIn.whenIdle(key.slice(0, key.indexOf(":"))).then(() => client?.close()).catch(() => undefined);
    else await client?.close().catch(() => undefined);
    this.#s.egress.close(`connector:${key}`);
  }
  async closeAll(userId?: string): Promise<void> { await Promise.all([...this.#live.keys()].filter((key) => !userId || key.startsWith(`${userId}:`)).map((key) => this.#stop(key))); }

  #begin(userId: string, id: string): void {
    const described = this.describe(userId, id);
    if (["off", "needs-values", "needs-consent"].includes(described.state)) return;
    const live = this.#state(userId, id);
    if (live.starting || this.#ending.has(`${userId}:${id}`)) return;
    // One that was stopped can end after the next has begun, and must not pass for it.
    const starting: Promise<void> = this.#start(userId, id, live).finally(() => { if (live.starting === starting) live.starting = undefined; this.#s.changed(userId); });
    live.starting = starting;
  }
  async #start(userId: string, id: string, live: Live): Promise<void> {
    const generation = live.generation;
    if (id === builtInId && this.#s.builtIn) return this.#startBuiltIn(userId, live, this.#s.builtIn);
    const connector = this.#get(userId, id);
    const log = (line: string) => { live.log.push(line.slice(0, 2000)); if (live.log.length > 400) live.log.splice(0, 200); };
    const set = (change: Partial<Live>) => { if (live.generation === generation) Object.assign(live, change); };
    set({ state: "starting", problem: "", wantsHost: "", wantsScope: undefined, away: false });
    const computer = this.#computerOf(userId, connector);
    let lost: (() => boolean) | undefined;
    /** Asked again right before anything runs, because an installation takes minutes. */
    const refuse = () => {
      if (live.generation !== generation) throw new Error("It was stopped while it was starting.");
      const problem = this.#held(userId, connector);
      if (problem !== undefined) throw new ServerHeld(problem);
    };
    try {
      // While it was held, its hosts were left out.
      if (connector.stored.source) { await this.#s.applyNetwork(); refuse(); }
      const { type } = connector.stored.transport;
      const client: Client = type === "program" ? await (computer === undefined ? this.#startProgram(userId, connector, live, log, set, refuse) : this.#startOnComputer(userId, connector, computer, live, log, set, refuse)) : type === "account" ? await this.#startAccount(userId, id, live) : await this.#connectRemote(userId, connector, live);
      if (live.generation !== generation) { await client.close(); return; }
      lost = () => lostWith(client);
      if (this.#asksLate(userId, connector)) { await client.close(); throw new UnauthorizedError("Nobody has signed in yet."); }
      client.onclose = () => {
        if (live.generation !== generation || live.client !== client) return;
        if (computer !== undefined && lostWith(client)) this.#computerLost(userId, id, live, computer); else Object.assign(live, { state: "failed", problem: "The MCP server stopped. Restart it to try again.", client: undefined });
        this.#s.changed(userId);
      };
      const capabilities = client.getServerCapabilities();
      const tools = capabilities?.tools ? (await client.listTools(undefined, { timeout: startLimit })).tools : [];
      tools.forEach(toolHash);
      const prompts = capabilities?.prompts ? (await client.listPrompts(undefined, { timeout: startLimit }).catch(() => ({ prompts: [] }))).prompts : [];
      if (live.generation !== generation) { await client.close(); return; }
      this.#settleWaiting(userId, id, tools);
      this.#hearsNoMore(live, client);
      set({
        client, tools, state: "ready", problem: "", protocol: type === "account" ? "" : client.getProtocolEra() === "modern" ? "2026-07-28" : "earlier handshake", hasResources: Boolean(capabilities?.resources),
        prompts: prompts.map((prompt) => ({ name: prompt.name, description: prompt.description ?? "", arguments: (prompt.arguments ?? []).map((argument) => ({ name: argument.name, required: argument.required === true })) })),
      });
      // It has been there for a while, so what comes next is a new break.
      if (computer !== undefined) setTimeout(() => { if (live.client === client) live.returns = 0; }, 60_000).unref();
      // It said so while it was asked for them.
      if (live.stale) this.#toolsChanged(userId, id, live, client);
    } catch (error) {
      const cause = findCause(error);
      // Off and not failed, so that it goes on by itself once nothing speaks against it.
      if (cause instanceof ServerHeld) { if (live.generation === generation) await this.#stopHeld(userId, [connector]); }
      else if (cause instanceof HostNeeded) set({ state: "needs-host", wantsHost: cause.host, problem: `It signs in through ${cause.host}.` });
      // Whatever reason the service gives for not renewing a sign-in, a new one is what helps.
      else if (cause instanceof UnauthorizedError || cause instanceof OAuthError) { this.#choose(userId, id, { signedIn: false }); set({ state: "needs-sign-in", problem: "" }); }
      else if (cause instanceof InsufficientScopeError && !this.#ownKey(connector)) { const wantsScope = this.#missingScopes(userId, connector, cause).join(" "); this.#choose(userId, id, { signedIn: false }); set({ state: "needs-sign-in", problem: "", wantsScope }); }
      else if (computer !== undefined && live.generation === generation && (cause instanceof ComputerAway || lost?.())) this.#computerLost(userId, id, live, computer);
      else {
        const missing = live.log.findLast((line) => /not found|No such file/i.test(line));
        set({ state: "failed", problem: missing && connector.stored.transport.type === "program" ? `The program "${connector.stored.transport.command}" is not in the NewHarness image, or could not start: ${missing}` : (cause instanceof Error ? cause.message : String(cause)).slice(0, 500) });
        log(`Start failed: ${String(cause instanceof Error ? cause.message : cause)}`);
      }
    }
  }

  async #startAccount(userId: string, id: string, live: Live): Promise<Client> {
    const { accounts } = this.#parts;
    if (!accounts) throw new UserError("unavailable", "This server has no accounts.");
    const client = this.#newClient(live);
    await client.connect(await accounts.connect(userId, id), { timeout: startLimit });
    return client;
  }
  async #startBuiltIn(userId: string, live: Live, builtIn: BuiltInServer): Promise<void> {
    const { generation } = live;
    try {
      const client = this.#newClient(live);
      await client.connect(await builtIn.connect(userId), { timeout: startLimit });
      const { tools } = await client.listTools(undefined, { timeout: startLimit });
      if (live.generation !== generation) return void await client.close();
      Object.assign(live, { client, tools, state: "ready", problem: "" });
    } catch (error) {
      this.#s.log(`Built-in MCP server: ${String(error)}`);
      if (live.generation === generation) Object.assign(live, { state: "failed", problem: "It could not start. Restart it to try again." });
    }
  }
  /** The server says that its tools changed. Until they were read again none of them counts as allowed. */
  #toolsChanged(userId: string, id: string, live: Live, client: Client): void {
    // One that is still starting reads them anyway.
    if (live.client !== undefined && live.client !== client) return;
    live.stale = true;
    if (live.client) live.rereadTimer ??= setTimeout(() => { live.rereadTimer = undefined; if (live.client === client && live.stale) void this.#reread(userId, id, live, client); }, rereadDelay).unref();
  }
  /** Once the server cannot tell any more that its tools changed, they are read again before the next use. */
  #hearsNoMore(live: Live, client: Client, listening = client.autoOpenedSubscription): void {
    void listening?.closed.then((by) => { if (by === "remote" && live.client === client) Object.assign(live, { stale: true, deaf: true }); });
  }
  /** Never fails. When the tools could not be read, those from before stay and ask. */
  #reread(userId: string, id: string, live: Live, client: Client): Promise<void> {
    const read = async () => {
      try {
        if (live.deaf) {
          live.deaf = false;
          const listening = await client.listen({ toolsListChanged: true }, { timeout: listenLimit }).catch(() => undefined);
          if (listening) this.#hearsNoMore(live, client, listening);
        }
        if (live.client !== client) return;
        live.stale = false;
        const { tools } = await this.#asked(live, (signal) => client.listTools(undefined, { timeout: startLimit, cacheMode: "refresh", signal }));
        tools.forEach(toolHash);
        if (live.client !== client) return;
        const asShown = (list: McpTool[]) => list.map((tool) => `${toolHash(tool)} ${forModel(tool)}`).join();
        const isSame = asShown(tools) === asShown(live.tools);
        live.tools = tools;
        // Pages answer this by asking for the list, so it is said only when there is something new.
        if (!isSame) this.#s.changed(userId);
      } catch (error) {
        const connector = this.#defined(userId).find((each) => each.id === id);
        if (live.client !== client || (connector && this.#lapse(userId, connector, live, client, error))) return;
        live.stale = true;
        this.#s.log(`Tools of an MCP server (${id}) could not be read again: ${error instanceof Error ? error.name : "unknown error"}`);
      }
    };
    const reading: Promise<void> = (live.rereading ??= read().finally(() => { if (live.rereading === reading) live.rereading = undefined; }));
    return reading;
  }
  /** `changed` is told when the server says that its tools are others. */
  #newClient(live: Live, changed?: (client: Client) => void): Client {
    const client: Client = new Client({ name: "NewHarness", version: "0.1.0" }, { ...(changed && { listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => changed(client) } } }), capabilities: { elicitation: { form: {}, url: {} } }, versionNegotiation: { mode: "auto", probe: { timeoutMs: 8000 } }, logger: {} as never });
    client.setRequestHandler("elicitation/create", async (request) => {
      const { ask } = live;
      if (!ask) return { action: "cancel" };
      const params = request.params as { mode?: string; message?: string; url?: string; requestedSchema?: { properties?: Record<string, { type?: string; title?: string; description?: string; enum?: unknown[]; oneOf?: { const: string }[]; default?: unknown }>; required?: string[] } };
      const message = String(params.message ?? "");
      if (params.mode === "url") {
        if (!/^https:\/\//i.test(params.url ?? "")) return { action: "decline" };
        const answer = await ask({ kind: "link", connector: "", message, url: params.url as string });
        return { action: answer.kind === "link" && answer.accept ? "accept" : "decline" };
      }
      const required = params.requestedSchema?.required ?? [];
      const fields = Object.entries(params.requestedSchema?.properties ?? {}).map(([name, field]) => {
        const options = (field.enum ?? field.oneOf?.map((entry) => entry.const) ?? []).map(String);
        return { name, label: field.title ?? name, help: field.description ?? "", options, required: required.includes(name), initial: field.default === undefined ? "" : String(field.default), type: options.length ? "choice" as const : field.type === "boolean" ? "boolean" as const : field.type === "number" || field.type === "integer" ? "number" as const : "text" as const };
      });
      const answer = await ask({ kind: "form", connector: "", message, fields });
      return answer.kind === "form" && answer.accept ? { action: "accept", content: answer.values ?? {} } : { action: "decline" };
    });
    return client;
  }

  async #startProgram(userId: string, connector: Defined, live: Live, log: (line: string) => void, set: (change: Partial<Live>) => void, refuse: () => void): Promise<Client> {
    const sandbox = this.#s.sandbox();
    if (!sandbox.available) throw new UserError("unavailable", `MCP servers that are programs cannot run here: ${sandbox.reason}`);
    const { transport } = connector.stored;
    if (transport.type !== "program") throw new Error("not a program");
    const choices = this.#choices(userId, connector.id);
    const own = workspaceOf(connector.stored);
    // One of a workspace works in that folder and in no other.
    const mounts = (own === null ? choices.workspaces : [own]).flatMap((id) => this.#s.workspaceMount(userId, id) ?? []);
    if (own !== null && !mounts[0]) throw new UserError("unavailable", "The workspace of this MCP server no longer exists.");
    const pluginId = pluginOf(connector.stored), plugin = pluginId === null ? undefined : this.pluginPlace(userId, pluginId);
    if (pluginId !== null && !plugin) throw new UserError("unavailable", "The plugin of this MCP server is no longer installed.");
    const texts = [transport.command, ...transport.args, ...Object.values(transport.environment)].join("\n");
    const paths = own === null ? [] : [...transport.secretEnvironment, ...[...texts.matchAll(placeholder)].map((match) => match[1] as string)].filter(namesWorkspace);
    const values = { ...this.#values(userId, connector), ...Object.fromEntries(paths.map((name) => [name, mounts[0]?.inside ?? ""])), ...(plugin && Object.fromEntries(pluginRoots.map((name) => [name, plugin.inside]))) };
    const base = this.#programFolder(userId, connector.id);
    const bundle = join(this.#s.dataDir, "bundles", connector.id);
    const extra = [...mounts.map((mount) => ({ ...mount, writable: true })), ...(plugin ? [{ host: plugin.host, inside: plugin.inside, writable: false }] : [])];
    const folders: ProgramFolders = { home: join(base, "home"), install: join(base, "install"), bundle: existsSync(bundle) ? bundle : null, extra };
    const environment = Object.fromEntries([...Object.entries(transport.environment).map(([name, value]) => [name, expand(value, values)]), ...transport.secretEnvironment.map((name) => [name, values[name] ?? ""])]) as Record<string, string>;
    let command = [transport.command, ...transport.args].map((part) => expand(part, values));
    const run = packageRunner(command[0] ?? "", command.slice(1));
    if (run) command = await this.#ensureInstalled(userId, connector, folders, run, log, set, refuse);
    const key = `connector:${userId}:${connector.id}`;
    const socket = await this.#s.egress.socket(key, { user: userId, purpose: "sandbox", hosts: () => (this.#held(userId, connector) === undefined ? this.#choices(userId, connector.id).hosts : []) });
    refuse();
    const client = this.#newClient(live, (from) => this.#toolsChanged(userId, connector.id, live, from));
    log(`Starting: ${this.#consentText(userId, connector)}`);
    const hide = this.#hiding(userId, connector);
    const child = startProgram(folders, command, environment, socket);
    await client.connect(new ProgramTransport(child, (line) => { log(hide(line)); }), { timeout: startLimit });
    return client;
  }

  /** Installs a package once, from the registry only, and from then on runs that copy without any network. */
  async #ensureInstalled(userId: string, connector: Defined, folders: ProgramFolders, run: NonNullable<ReturnType<typeof packageRunner>>, log: (line: string) => void, set: (change: Partial<Live>) => void, refuse: () => void): Promise<string[]> {
    const own = `${userId}:${connector.id}`;
    // An earlier installation writes into the same folder. It is of no use any more, and has to be over first.
    for (let earlier = this.#installations.get(own); earlier; earlier = this.#installations.get(own)) { earlier.end.abort(); await earlier.over; }
    refuse();
    const marker = join(folders.install, "..", `installed-${sha256(run.name).slice(0, 16)}`);
    if (!isInstalled(marker)) {
      set({ state: "installing" });
      this.#s.changed(userId);
      // The folder holds one package at a time, so what was there before no longer counts as installed.
      const base = join(folders.install, "..");
      for (const name of existsSync(base) ? readdirSync(base) : []) if (name.startsWith("installed-")) rmSync(join(base, name));
      rmSync(folders.install, { recursive: true, force: true });
      const key = `install:${own}`;
      const end = new AbortController();
      const over = Promise.withResolvers<void>();
      this.#installations.set(own, { end, over: over.promise });
      const command = installCommand(run.kind, run.name);
      try {
        const socket = await this.#s.egress.socket(key, { user: userId, purpose: "package", hosts: () => packageHosts });
        this.#installing.add(key);
        await this.#s.applyNetwork();
        refuse();
        const result = await installPackage(folders, command, socket as string, AbortSignal.any([end.signal, AbortSignal.timeout(310_000)]));
        refuse();
        result.output.split("\n").filter(Boolean).slice(-40).forEach(log);
        if (result.exitCode !== 0) throw new UserError("unavailable", `${run.name} could not be installed. The log says why.`);
        // Before the next one may begin, which would put something else into the folder.
        writeFileSync(marker, now());
      } finally {
        this.#installing.delete(key);
        this.#s.egress.close(key);
        this.#installations.delete(own);
        over.resolve();
        await this.#s.applyNetwork();
      }
      set({ state: "starting" });
    }
    let { program } = run;
    if (run.kind === "npm" && !program) {
      const found = npmProgram(folders.install, run.name);
      program = found.program;
      log(`Using ${run.name.replace(/(?<=.)@[^/]*$/, "")} ${found.version}`);
    }
    return [run.kind === "npm" ? `/install/node_modules/.bin/${program}` : `/install/bin/${program}`, ...run.rest];
  }
  readonly #installing = new Set<string>();
  /** The installation under way for one person's server: how to end it, and when it is over. */
  readonly #installations = new Map<string, { end: AbortController; over: Promise<void> }>();
  get installing(): boolean { return this.#installing.size > 0; }

  /** Whether this person agreed that this server's connection may go to this host. */
  #agreedTo(userId: string, { id, stored: { transport } }: Defined, url: URL): boolean {
    if (transport.type !== "remote") return false;
    return url.hostname === new URL(transport.url).hostname || this.#choices(userId, id).hosts.some((host) => host === url.hostname || host === `${url.hostname}:${portOf(url)}`);
  }
  /** Every request of a remote connector goes through the helper, and only to hosts this person agreed to. An answer that is too large ends there. */
  #remoteFetch(userId: string, connector: Defined) {
    const { transport } = connector.stored;
    const own = transport.type === "remote" ? new URL(transport.url).host : "";
    const fetch = this.#s.fetchFor(userId);
    return async (input: string | URL, init?: RequestInit): Promise<Response> => {
      let url = new URL(String(input));
      for (let hop = 0; hop < 5; hop++) {
        const held = this.#held(userId, connector);
        if (held !== undefined) throw new ServerHeld(held);
        if (!this.#agreedTo(userId, connector, url)) throw new HostNeeded(url.hostname);
        // The service names the port, and the administrator may have listed only another one.
        if (url.host !== own && !this.#s.mayReach(userId, url.hostname, portOf(url))) throw new UserError("refused", `${url.host} is not on the administrator's list of hosts. Ask them to add it.`);
        const headers = Object.fromEntries(new Headers(init?.headers));
        const response = await fetch(url.href, { method: init?.method ?? "GET", headers, ...(init?.body ? { body: String(init.body) } : {}), ...(init?.signal ? { signal: init.signal } : {}) });
        const next = [301, 302, 307, 308].includes(response.status) && (init?.method ?? "GET") === "GET" ? response.headers.get("location") : null;
        // Whoever waits is told here: from a stream that ends the MCP library would conclude nothing and go on waiting.
        if (!next) return limited(response, () => { for (const request of this.#state(userId, connector.id).waiting) request.abort(); });
        await response.body?.cancel();
        const target = new URL(next, url);
        // A token is never carried to another host by a redirect.
        if (target.host !== url.host && headers.authorization) throw new HostNeeded(target.hostname);
        url = target;
      }
      throw new Error("Too many redirects.");
    };
  }
  /** Asks a connection for something, and says so when the answer was too large. */
  async #asked<T>(live: Live, request: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const tooLarge = new AbortController();
    live.waiting.add(tooLarge);
    try { return await request(signal ? AbortSignal.any([signal, tooLarge.signal]) : tooLarge.signal); } catch (error) {
      if (tooLarge.signal.aborted && !signal?.aborted) throw new UserError("unavailable", "The answer was too large.");
      throw error;
    } finally { live.waiting.delete(tooLarge); }
  }
  /** With `start` for a sign-in that a person begins, else for a connection that uses the one there is. */
  #provider(userId: string, connector: Defined, start?: SignInStart): ConnectorSignIn {
    const { transport } = connector.stored;
    const clientSecret = this.#hasAppSecret(connector.stored) ? this.#values(userId, connector)[appSecret] : undefined;
    return new ConnectorSignIn({ secrets: this.#s.secrets, owner: this.#owner(userId, connector), connectorId: connector.id, clientId: transport.type === "remote" ? transport.clientId : "", clientSecret, start, isSame: () => this.#movesOf(userId, connector.id) === connector.moves, extras: services.find(({ id }) => id === connector.stored.serviceId)?.authorizeExtras });
  }
  /** Some services answer strangers and want a sign-in only once a tool is called. A client ID says that there is one, and nobody has signed in yet. */
  #asksLate(userId: string, connector: Defined): boolean {
    const { transport } = connector.stored;
    return transport.type === "remote" && transport.clientId !== "" && !this.#ownKey(connector) && !this.#provider(userId, connector).tokens();
  }
  /** Whether it is reached with a key of its own, so that there is nothing to sign in to. */
  #ownKey({ stored: { transport } }: Defined): boolean { return transport.type === "remote" && [...Object.keys(transport.headers), ...transport.secretHeaders].some((name) => name.toLowerCase() === "authorization"); }
  /** The permissions the sign-in in use was given, as far as that is known. */
  #scopesInUse(userId: string, connector: Defined): string[] {
    const { granted } = this.#provider(userId, connector);
    const { scopes, added } = this.#choices(userId, connector.id);
    return granted.length ? granted : [...new Set([...this.#storedScopes(connector), ...scopes, ...added])];
  }
  #storedScopes({ stored: { transport } }: Defined): string[] { return transport.type === "remote" ? (transport.scopes ?? []) : []; }
  /** A service names all that a request needs. What it has already is of no interest, unless that is all it names. */
  #missingScopes(userId: string, connector: Defined, { requiredScope }: InsufficientScopeError): string[] {
    const named = scopeNames(requiredScope).slice(0, 10);
    const inUse = this.#scopesInUse(userId, connector);
    const missing = named.filter((name) => !inUse.includes(name));
    return missing.length ? missing : named;
  }
  /** Keeps the connection, because the sign-in still works for everything else, and says what is missing. */
  #permissionMissing(userId: string, connector: Defined, live: Live, error: InsufficientScopeError): PermissionMissing {
    const missing = this.#missingScopes(userId, connector, error);
    const names = quoteOutside(missing.join(", "));
    if (this.#ownKey(connector)) return new PermissionMissing(names ? `The service wants one more permission: ${names}. The key saved for this MCP server does not have it. Do not try again.` : "The service refused this because a permission is missing, and did not say which.");
    if (live.wantsScope !== missing.join(" ")) { live.wantsScope = missing.join(" "); this.#s.changed(userId); }
    return new PermissionMissing(names ? `The service wants one more permission: ${names}. The user can allow it on this MCP server's page. Do not try again.` : "The service refused this because a permission is missing, and did not say which.");
  }
  /** Where a remote connector is, with the headers it wants and the way there. */
  #remote(userId: string, connector: Defined): { url: URL; headers: Record<string, string>; fetch: (input: string | URL, init?: RequestInit) => Promise<Response> } {
    const { transport } = connector.stored;
    if (transport.type !== "remote") throw new Error("not remote");
    const values = this.#values(userId, connector);
    const headers = Object.fromEntries([...Object.entries(transport.headers).map(([name, value]) => [name, basic(value, values) ?? expand(value, values)]), ...transport.secretHeaders.map((name) => [name, values[name] ?? ""])]) as Record<string, string>;
    return { url: new URL(expand(transport.url, values)), headers, fetch: this.#remoteFetch(userId, connector) };
  }
  async #connectRemote(userId: string, connector: Defined, live: Live, signsIn?: ConnectorSignIn): Promise<Client> {
    const provider = signsIn ?? this.#provider(userId, connector);
    const { url, headers, fetch } = this.#remote(userId, connector);
    // A missing permission is told to the person. The library would otherwise go and ask for it by itself.
    const options = { fetch, requestInit: { headers }, onInsufficientScope: "throw" as const, ...(this.#ownKey(connector) ? {} : { authProvider: provider }) };
    const connect = async (channel: Transport) => { const client = this.#newClient(live, signsIn ? undefined : (from) => this.#toolsChanged(userId, connector.id, live, from)); await client.connect(channel, { timeout: startLimit }); return client; };
    try {
      return await connect(new StreamableHTTPClientTransport(url, options));
    } catch (error) {
      const cause = findCause(error);
      // Only an old-style server answers this way; anything else is a real failure.
      const status = Number((cause as { status?: number; code?: number }).status ?? (cause as { code?: number }).code);
      if (cause instanceof HostNeeded || cause instanceof UnauthorizedError || ![404, 405].includes(status)) throw error;
      return connect(new SSEClientTransport(url, options as never));
    }
  }

  // Signing in to a third party

  /**
   * `origin` is where the browser is. `chosen` are the permissions the person wants; none of them lets the service decide. `back` is the way
   * back they want, in place of the one that suits the service.
   */
  async signIn(userId: string, id: string, origin: string, chosen?: string[], back?: WayBack): Promise<{ url: string; return: WayBack; expiresAt: string; choose: { offered: string[]; before: string[] } | null }> {
    const connector = this.#get(userId, id);
    if (connector.stored.transport.type !== "remote") throw new UserError("invalid", "This MCP server has nothing to sign in to.");
    await this.#mayUse(userId, connector);
    if (this.#hasAppSecret(connector.stored) && !this.#values(userId, connector)[appSecret]) throw new UserError("unavailable", "The client secret of this MCP server is missing. Whoever added it has to give it first.");
    const live = this.#state(userId, id);
    let provider: ConnectorSignIn | undefined;
    let way: WayBack = "itself";
    try {
      const service = await this.#signInServer(userId, connector);
      // From here on what is stored is read again, and could be meant for another address by now.
      this.#refuseMoved(userId, connector);
      this.#refusePlainHttp(connector, service);
      way = back ?? wayBack(origin, service?.authorizationServerUrl);
      const redirectUrl = returnAddress(origin, way);
      // Asked for permissions first, a person starts twice. The app is not registered twice for that.
      const before = [...this.#signIns.values()].find((entry) => entry.userId === userId && entry.connectorId === id && entry.provider.redirectUrl === redirectUrl);
      provider = this.#provider(userId, connector, { redirectUrl, origin, client: before?.provider.registered, document: way === "itself" && this.#parts.reach() === "public" ? documentAddress(origin) : undefined });
      const client = await this.#connectRemote(userId, connector, live, provider);
      await client.close();
      if (!provider.address && connector.stored.transport.clientId && !this.#ownKey(connector)) { const { url, fetch } = this.#remote(userId, connector); await auth(provider, { serverUrl: url, fetchFn: fetch }); }
    } catch (error) {
      this.#refuseMoved(userId, connector);
      const cause = findCause(error);
      if (cause instanceof HostNeeded) throw this.#hostNeeded(userId, live, cause);
      if (cause instanceof UserError) throw cause;
      if (!provider?.address) throw new UserError("unavailable", `The sign-in could not start: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    this.#refuseMoved(userId, connector);
    if (!provider?.address) { await this.restart(userId, id); throw new UserError("conflict", "This MCP server does not need a sign-in."); }
    this.#refusePlainHttp(connector, provider.discoveryState());
    if (!["https:", "http:"].includes(provider.address.protocol)) throw new UserError("refused", "The MCP server asked for a sign-in address that is not a web page.");
    const { scopes, choose, added } = this.#permissions(userId, connector, live, provider, chosen);
    if (scopes) provider.askFor(scopes);
    const at = Date.now();
    for (const [state, entry] of this.#signIns) if (entry.expires < at) this.#signIns.delete(state);
    this.#signIns.set(provider.stateValue, { userId, connectorId: id, provider, scopes: chosen && scopes, added, expires: at + signInLimit });
    return { url: provider.address.href, return: way, expiresAt: new Date(at + signInLimit).toISOString(), choose };
  }
  /** For a sign-in that was under way when the address changed: what came of it belongs to the old one. */
  #refuseMoved(userId: string, { id, moves }: Defined): void { if (this.#movesOf(userId, id) !== moves) throw signInUnknown(); }
  #hostNeeded(userId: string, live: Live, { host }: HostNeeded): UserError {
    Object.assign(live, { state: "needs-host", wantsHost: host, problem: `It signs in through ${host}.` });
    this.#s.changed(userId);
    return new UserError("refused", `It signs in through ${host}. Allow that host first.`);
  }
  #refusePlainHttp({ stored }: Defined, service: OAuthDiscoveryState | undefined): void {
    if (sendsCodeInTheClear(service)) throw new UserError("refused", `The sign-in of ${stored.name} runs over plain http, so no code is sent there. Use a key instead, or give the service an https address.`);
  }
  /** Who signs people in for this service. It has to be known before the way back is chosen. Nothing when the service lets everyone in. */
  async #signInServer(userId: string, connector: Defined): Promise<OAuthDiscoveryState | undefined> {
    if (this.#ownKey(connector)) return undefined;
    const provider = this.#provider(userId, connector);
    const known = provider.discoveryState();
    // One that was refused may have been put right since.
    if (known && !sendsCodeInTheClear(known)) return known;
    const { url, headers, fetch } = this.#remote(userId, connector);
    const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "NewHarness", version: "0.1.0" } } };
    const signal = AbortSignal.timeout(startLimit);
    const response = await fetch(url, { method: "POST", headers: { ...headers, accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify(hello), signal });
    const { resourceMetadataUrl } = extractWWWAuthenticateParams(response);
    await response.body?.cancel();
    if (response.status !== 401 && !(connector.stored.transport.type === "remote" && connector.stored.transport.clientId)) return undefined;
    const found = await discoverOAuthServerInfo(url, { ...(resourceMetadataUrl && { resourceMetadataUrl }), fetchFn: (input, init) => fetch(input, { signal, ...init }) });
    const discovery: OAuthDiscoveryState = { ...found, authorizationServerUrl: String(found.authorizationServerUrl), ...(resourceMetadataUrl && { resourceMetadataUrl: resourceMetadataUrl.href }) };
    provider.saveDiscoveryState(discovery);
    return discovery;
  }
  /** What a sign-in asks for. Without `scopes` the address stays as the library made it. */
  #permissions(userId: string, connector: Defined, live: Live, provider: ConnectorSignIn, chosen: string[] | undefined): { scopes?: string[]; choose: { offered: string[]; before: string[] } | null; added: string[] } {
    const { scopes: last, added: earlier } = this.#choices(userId, connector.id);
    const stored = this.#storedScopes(connector);
    const wanted = scopeNames(live.wantsScope);
    const { asked, offered: listed } = provider;
    // With stored permissions those hold, and only what the service asked for later can join them.
    const offered = [...new Set(stored.length ? [...stored, ...earlier, ...wanted] : [...listed, ...asked, ...earlier, ...wanted, ...(wanted.length ? this.#scopesInUse(userId, connector) : [])])];
    const foreign = chosen?.find((name) => !offered.includes(name));
    if (foreign !== undefined) throw new UserError("refused", `This MCP server does not offer the permission "${foreign}".`);
    if (stored.length) return { scopes: [...new Set([...stored, ...earlier, ...(chosen ?? [])])], choose: null, added: [...new Set([...earlier, ...wanted.filter((name) => chosen?.includes(name))])] };
    // What the person did not tick this time was taken back, and must not return once permissions are stored.
    if (chosen) return { scopes: chosen, choose: null, added: [...new Set([...earlier, ...wanted])].filter((name) => chosen.includes(name)) };
    const asksForAll = listed.length > 1 && listed.every((name) => asked.includes(name));
    if (!asksForAll && !earlier.length && !wanted.length) return { choose: null, added: earlier };
    const before = last.length || !wanted.length ? last : this.#scopesInUse(userId, connector);
    return { choose: { offered, before: before.filter((name) => offered.includes(name)) }, added: earlier };
  }
  /** The browser came back with a code, or the person brought it for the connector `id`. It counts only for the person who started, and once. */
  async finishSignIn(userId: string, params: URLSearchParams, id?: string): Promise<Connector> {
    const state = params.get("state") ?? "";
    const pending = this.#signIns.get(state);
    if (!pending || pending.expires < Date.now() || pending.userId !== userId || (id !== undefined && pending.connectorId !== id)) throw signInUnknown();
    this.#signIns.delete(state);
    if (params.get("error")) throw new UserError("refused", `The sign-in was not completed: ${params.get("error_description") ?? params.get("error")}`);
    const connector = this.#get(userId, pending.connectorId);
    await this.#mayUse(userId, connector);
    const { url, fetch } = this.#remote(userId, connector);
    const channel = new StreamableHTTPClientTransport(url, { authProvider: pending.provider, fetch });
    try { await channel.finishAuth(params); } catch (error) {
      this.#refuseMoved(userId, connector);
      const cause = findCause(error);
      if (cause instanceof HostNeeded) throw this.#hostNeeded(userId, this.#state(userId, connector.id), cause);
      if (cause instanceof OAuthError && cause.code === OAuthErrorCode.InvalidGrant) throw new UserError("refused", id === undefined ? "The service no longer accepts this sign-in. Start it again from the MCP server's page." : "The service no longer accepts this address. Start the sign-in again and paste the address sooner.");
      // The service no longer knows the app, so nothing else that was started with that registration can succeed.
      if (cause instanceof OAuthError && [OAuthErrorCode.InvalidClient, OAuthErrorCode.UnauthorizedClient].some((code) => code === cause.code)) for (const [other, entry] of this.#signIns) if (entry.userId === userId && entry.connectorId === connector.id) this.#signIns.delete(other);
      // Said here and never logged, without anything that was sent to the service, because an answer can repeat it.
      const reason = [...params.values()].reduce((text, value) => (value.length > 3 ? text.replaceAll(value, "[hidden]") : text), cause instanceof Error ? cause.message : String(cause));
      throw new UserError("unavailable", `The sign-in could not be completed: ${this.withoutSecrets(userId, connector.id, reason).slice(0, 500)}`);
    }
    this.#refuseMoved(userId, connector);
    // The others whose connections waited for this one sign-in go on too.
    if (this.#owner(userId, connector) === SERVER_OWNER) for (const person of this.#everyone(userId)) if (person !== userId && this.#live.get(`${person}:${connector.id}`)?.state === "needs-sign-in") { await this.#stop(`${person}:${connector.id}`); this.#s.changed(person); }
    this.#choose(userId, connector.id, { signedIn: true, signedInAt: now(), added: pending.added, ...(pending.scopes && { scopes: pending.scopes }) });
    return this.restart(userId, connector.id);
  }
  /** Everyone, this person first. */
  #everyone(userId: string): string[] { return [...new Set([userId, ...this.#parts.people()])]; }
  /** The service is asked first, and the sign-in is forgotten here whatever it says. */
  async signOut(userId: string, id: string): Promise<Connector & { endedAtService?: boolean }> {
    const connector = this.#get(userId, id);
    // One sign-in for everyone ends for everyone.
    const people = this.#owner(userId, connector) === SERVER_OWNER ? this.#everyone(userId) : [userId];
    const [ended] = await this.#endAccess(connector, people, () => {
      this.#provider(userId, this.#get(userId, id)).forget();
      for (const person of people) if (person === userId || this.#choices(person, id).signedIn) this.#choose(person, id, { signedIn: false, added: [] });
    });
    for (const person of people) if (person !== userId) this.#s.changed(person);
    return { ...await this.restart(userId, id), ...(ended !== undefined && { endedAtService: ended }) };
  }
  /** Stops the connections of these people, asks the service to end what each of them signed in to, all at the same time, and then does `forget`. Nothing can use or renew a sign-in meanwhile. */
  async #endAccess(connector: Defined, people: string[], forget: () => void): Promise<(boolean | undefined)[]> {
    const { id } = connector;
    const keys = people.map((person) => `${person}:${id}`);
    for (const key of keys) this.#ending.add(key);
    try {
      for (const [state, entry] of this.#signIns) if (entry.connectorId === id && people.includes(entry.userId)) this.#signIns.delete(state);
      // One that is being finished or renewed at this moment can store nothing from here on.
      for (const person of people) this.#moves.set(`${person}:${id}`, this.#movesOf(person, id) + 1);
      for (const key of keys) { await this.#stop(key); await this.#installations.get(key)?.over; }
      // What several people share is ended once, by one who agreed to where it was signed in.
      const byOwner = Map.groupBy(people, (person) => this.#owner(person, connector));
      const ended = await Promise.all([...byOwner.values()].map((all) => this.#tellService(all.find((person) => this.#choices(person, id).signedIn) ?? (all[0] as string), connector)));
      forget();
      return ended;
    } finally { for (const key of keys) this.#ending.delete(key); }
  }
  /** Whether the service confirmed that it ended this person's access. Undefined when there is none. Never fails. */
  async #tellService(userId: string, connector: Defined): Promise<boolean | undefined> {
    const telling = {};
    try {
      const ending = this.#provider(userId, { ...connector, moves: this.#movesOf(userId, connector.id) }).ending();
      if (!ending) return ending === null ? false : undefined;
      const { address, requests } = ending;
      const signal = AbortSignal.timeout(endLimit);
      const late = new Promise<never>((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("There was no answer in time.")), { once: true }); });
      const tell = async () => {
        // It may be switched off, and its hosts closed with it.
        if (this.#agreedTo(userId, connector, address)) { this.#told.set(telling, [address.hostname]); await this.#s.applyNetwork(); }
        const fetch = this.#remoteFetch(userId, connector);
        const answers = await Promise.all(requests.map(async ({ headers, body }) => { const response = await fetch(address, { method: "POST", headers, body, signal }); await response.body?.cancel(); return response.status === 200; }));
        return answers.every(Boolean);
      };
      return await Promise.race([tell(), late]);
    } catch (error) {
      // Without its words, because they could repeat a token.
      this.#s.log(`An MCP server (${connector.id}) was not told that an access ended: ${error instanceof HostNeeded ? "its host was not agreed to" : error instanceof Error ? error.name : "unknown error"}`);
      return false;
    } finally { if (this.#told.delete(telling)) await this.#s.applyNetwork(); }
  }
  /** Whether the administrator lets this person's files go where a service wants them. */
  mayUpload(userId: string, { hosts }: Upload): void {
    for (const host of hosts) if (!this.#s.mayReach(userId, ...hostAndPort(host))) throw new UserError("refused", `${host} is not on the administrator's list of hosts. Ask them to add it.`);
  }
  /** Lets one file go to the hosts of a recipe, which are open only for as long as this takes. */
  async forUpload<T>(userId: string, id: string, upload: Upload, signal: AbortSignal, send: (fetch: Fetch) => Promise<T>): Promise<T> {
    this.mayUpload(userId, upload);
    const opened = {};
    const fetch: Fetch = async (url, init) => {
      const held = this.#held(userId, this.#get(userId, id));
      if (held !== undefined) throw new ServerHeld(held);
      try { return await this.#s.fetchFor(userId)(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(uploadLimit)]) }); } catch (error) {
        if (signal.aborted) throw error;
        // Without its words, because they could repeat the address.
        this.#s.log(`A file for an MCP server (${id}) was not sent: ${error instanceof Error ? error.name : "unknown error"}`);
        throw new UserError("unavailable", `The file could not be sent to ${new URL(url).host}.`);
      }
    };
    this.#told.set(opened, upload.hosts.map((host) => hostAndPort(host)[0]));
    try { await this.#s.applyNetwork(); return await send(fetch); } finally { this.#told.delete(opened); await this.#s.applyNetwork(); }
  }
  /** What to say when the sign-in is what is missing now. */
  #lapsed(userId: string, connector: Defined, live: Live, name = connector.stored.name, again = this.#choices(userId, connector.id).signedInAt !== undefined): SignInLapsed | undefined {
    if (live.state !== "needs-sign-in") return undefined;
    return new SignInLapsed(name, this.#owner(userId, connector) !== SERVER_OWNER || this.#parts.isAdministrator(userId), again);
  }
  /** After a request that failed: when the service does not take the sign-in any more, the connection ends at once, and that is told once. */
  #lapse(userId: string, connector: Defined, live: Live, client: Client, error: unknown, name?: string): SignInLapsed | undefined {
    const cause = findCause(error);
    // Another request can have found out before, or the person has signed in again since.
    if (live.client === client && (cause instanceof UnauthorizedError || cause instanceof OAuthError)) {
      clearTimeout(live.rereadTimer);
      Object.assign(live, { state: "needs-sign-in", problem: "", client: undefined, tools: [], prompts: [], hasResources: false, stale: false, deaf: false, rereadTimer: undefined });
      void client.close().catch(() => undefined);
      this.#choose(userId, connector.id, { signedIn: false });
      this.#s.changed(userId);
    }
    return this.#lapsed(userId, connector, live, name, true);
  }
  /** What to say of a tool with this full name when its server only waits for a sign-in. */
  lapsedTool(userId: string, full: string, workspaceId: string | null): { connector: string; connectorId: string; lapsed: SignInLapsed } | undefined {
    const connector = this.#byTool(userId, full, workspaceId);
    const lapsed = connector && this.#choices(userId, connector.id).enabled && this.#held(userId, connector) === undefined ? this.#lapsed(userId, connector, this.#state(userId, connector.id)) : undefined;
    return connector && lapsed && { connector: connector.stored.name, connectorId: connector.id, lapsed };
  }

  // What conversations use

  /** Starts what is switched on but not running, and waits a little for it. What is held stops, wherever it belongs. */
  async #ready(userId: string, fits: (connector: Defined) => boolean, rereads = true): Promise<void> {
    const defined = this.#defined(userId);
    await this.#stopHeld(userId, defined.filter((connector) => this.#held(userId, connector) !== undefined));
    const waiting: Promise<void>[] = [];
    for (const connector of [...defined.filter(fits).map((each) => this.#describe(userId, each)), ...(this.#s.builtIn ? [this.#describeBuiltIn(userId, this.#s.builtIn)] : [])]) {
      // Its computer has another name now, and that is a part of what was agreed to.
      if (connector.state === "needs-consent" && connector.runsOn !== undefined && connector.runsOn !== onServer && this.#state(userId, connector.id).state !== "off") waiting.push(this.#stop(`${userId}:${connector.id}`));
      if (connector.state === "starting" && this.#state(userId, connector.id).state === "off") this.#begin(userId, connector.id);
      const live = this.#state(userId, connector.id);
      if (live.starting) waiting.push(live.starting);
      else if (rereads && isUnsure(live) && live.client) waiting.push(this.#reread(userId, connector.id, live, live.client));
    }
    if (waiting.length) await Promise.race([Promise.all(waiting), new Promise((resolve) => setTimeout(resolve, 20_000))]);
  }
  /** For the MCP screen, which shows the servers of all workspaces. It asks each time something changes, so it has no tools read again: a server that changes them all the time would keep both busy. */
  wake(userId: string): void { this.#ready(userId, () => true, false).catch((error: unknown) => this.#s.log(`MCP servers: ${String(error)}`)); }
  /** `workspaceId` is the conversation's. Left out, only what belongs to the person as a whole is meant, and nothing of a workspace is started. */
  async tools(userId: string, workspaceId?: string | null): Promise<FoundTool[]> {
    await this.#ready(userId, ({ stored }) => isServerOf({ workspaceId: workspaceOf(stored) }, workspaceId));
    return this.readyNow(userId, workspaceId);
  }
  /** What is ready now, without waiting for anything to start. */
  readyNow(userId: string, workspaceId?: string | null): FoundTool[] {
    const defined = this.#defined(userId);
    const names = this.#names(userId, defined, workspaceId);
    const added = defined.flatMap((connector) => {
      const live = this.#state(userId, connector.id);
      const called = names.get(connector.id);
      if (called === undefined || live.state !== "ready" || this.#held(userId, connector) !== undefined) return [];
      const choices = this.#choices(userId, connector.id);
      const { name } = connector.stored;
      const ofWorkspace = workspaceOf(connector.stored) !== null;
      // One that was saved under the built-in server's name before there was one, or put there by hand, does not pass for it.
      const taken = !ofWorkspace && this.#s.builtIn !== undefined && isBuiltInName(name);
      // On a card too it is told apart from the person's own of the same name.
      const shown = taken ? `${name} (added)` : called === slug(name) ? name : `${name} (${called.slice(slug(name).length + 1)})`;
      const settingOf = (tool: McpTool) => {
        const known = this.#settingOf(userId, connector, choices, tool);
        // The server may have changed it, and it was not read again yet.
        return isUnsure(live) && known.setting === "allow" ? { ...known, setting: "ask" as const } : known;
      };
      const uploads = connector.stored.transport.type === "remote" ? services.find(({ id }) => id === connector.stored.serviceId)?.uploads : undefined;
      const uploadOf = (tool: McpTool) => { const upload = uploads?.find((each) => each.tool === tool.name); return upload && { upload }; };
      return live.tools.filter(forModel).map((tool) => ({ connector: shown, connectorId: connector.id, tool, ...uploadOf(tool), ...settingOf(tool), ...(connector.stored.transport.type === "account" && { asksItself: this.#parts.accounts?.asksItself(tool.name) === true }), full: `${called}${taken ? "-added" : ""}.${tool.name}`, builtIn: false, ofWorkspace })).filter((entry) => entry.setting !== "block");
    });
    const { builtIn } = this.#s;
    const live = this.#state(userId, builtInId);
    if (!builtIn || live.state !== "ready" || !this.#describeBuiltIn(userId, builtIn).enabled) return added;
    return [...added, ...this.#builtInTools(userId, builtIn, live).map((tool) => ({ connector: builtInName, connectorId: builtInId, tool, setting: builtIn.setting(tool.name), changed: false, alwaysAsks: false, full: `${builtInId}.${tool.name}`, builtIn: true, ofWorkspace: false }))];
  }
  #byTool(userId: string, full: string, workspaceId: string | null): Defined | undefined {
    const defined = this.#defined(userId);
    const names = this.#names(userId, defined, workspaceId);
    return defined.find(({ id }) => { const name = names.get(id); return name !== undefined && full.startsWith(`${name}.`); });
  }
  /** Why a tool with this full name cannot be called now, when its server is held. */
  heldTool(userId: string, full: string, workspaceId: string | null): { connector: string; connectorId: string; problem: string } | undefined {
    const connector = this.#byTool(userId, full, workspaceId);
    const problem = connector && this.#choices(userId, connector.id).enabled ? this.#held(userId, connector) : undefined;
    return connector && problem !== undefined ? { connector: connector.stored.name, connectorId: connector.id, problem } : undefined;
  }
  alwaysLoaded(userId: string): string[] { return this.#defined(userId).filter((connector) => { const choices = this.#choices(userId, connector.id); return choices.enabled && choices.alwaysLoad; }).map((connector) => connector.id).concat(this.#s.builtIn && this.#describeBuiltIn(userId, this.#s.builtIn).enabled && this.#choices(userId, builtInId).alwaysLoad ? [builtInId] : []); }

  /** How a tool of this server is given a file. A program cannot reach the person's folders, so it gets a copy in its own. */
  givingPlace(userId: string, id: string): GivingPlace {
    const connector = this.#get(userId, id);
    return connector.stored.transport.type === "program" && this.#computerOf(userId, connector) === undefined ? { folder: join(this.#programFolder(userId, id), "home"), inside: programHome } : "base64";
  }
  #programFolder(userId: string, id: string): string { return join(this.#s.userFolder(userId), "connectors", id); }

  /** One call at a time per connection, so a question the connector asks reaches the conversation that called it. Those of an account do not wait for each other, because a card can stay open for days. Only the tool that was found is called, as it was then. */
  async call(userId: string, found: FoundTool, args: Record<string, unknown>, ask: ToolContext["ask"], signal: AbortSignal, conversation: StoredConversation, how: CallNote = { conversationId: null, asked: false }): Promise<CallToolResult> {
    const live = this.#state(userId, found.connectorId);
    if (found.builtIn && this.#s.builtIn) {
      // Calls do not wait for each other here: one can be waiting for an answer in a job for days.
      const talk = this.#s.builtIn.open({ userId, conversation, ask, signal });
      try {
        if (!live.client) throw new UserError("unavailable", `${builtInName} is switched off.`);
        return (await live.client.callTool({ name: found.tool.name, arguments: args, _meta: talk.meta }, { timeout: longestWait, signal })) as CallToolResult;
      } finally { talk.close(); }
    }
    const connector = this.#get(userId, found.connectorId);
    const accounts = connector.stored.transport.type === "account" ? this.#parts.accounts : undefined;
    const run = async () => {
      await this.#mayUse(userId, connector);
      const { client } = live;
      const stopped = () => live.away ? new ComputerAway() : this.#lapsed(userId, connector, live, found.connector) ?? new UserError("unavailable", `${found.connector} is not running. The user can restart it on the MCP screen.`);
      if (!client) throw stopped();
      if (isUnsure(live)) await this.#reread(userId, connector.id, live, client);
      if (live.client !== client) throw stopped();
      signal.throwIfAborted();
      // The card, or the call before this one, can have taken days.
      if ((isUnsure(live) && !how.asked) || !live.tools.some((tool) => forModel(tool) && tool.name === found.tool.name && toolHash(tool) === toolHash(found.tool))) throw new ToolChanged(found.full);
      const at = now();
      let ok = false, { asked } = how;
      const talk = accounts?.open({ userId, conversation, signal, ask: (request, taken) => { asked = true; return ask(request, taken); } });
      if (!talk) live.ask = (request) => ask({ ...request, ...("connector" in request ? { connector: found.connector } : {}) } as Ask);
      try {
        const result = (await this.#asked(live, (either) => client.callTool({ name: found.tool.name, arguments: args, ...(talk && { _meta: talk.meta }) }, { timeout: talk ? longestWait : callLimit, signal: either, resetTimeoutOnProgress: true, onprogress: () => {} }), signal)) as CallToolResult;
        ok = result.isError !== true;
        return result;
      } catch (error) {
        if (lostWith(client) && !signal.aborted) throw new ComputerAway();
        // It was switched off or restarted, and the call ended with it.
        if (talk && live.client !== client && !signal.aborted) throw stopped();
        const cause = findCause(error);
        throw cause instanceof InsufficientScopeError ? this.#permissionMissing(userId, connector, live, cause) : this.#lapse(userId, connector, live, client, error, found.connector) ?? error;
      } finally { if (talk) talk.close(); else live.ask = undefined; this.#note(userId, found, { ...how, asked }, at, ok); }
    };
    if (accounts) return run();
    const work = live.turn.catch(() => undefined).then(run);
    live.turn = work;
    if (connector.scope === "shared" && connector.stored.sharedCredential) this.#s.audit(userId, "used a shared MCP server", `${found.connector}: ${found.tool.name}`);
    return work;
  }
  async prompt(userId: string, connectorSlug: string, name: string, args: string, workspaceId?: string | null): Promise<string | undefined> {
    await this.#ready(userId, ({ stored }) => isServerOf({ workspaceId: workspaceOf(stored) }, workspaceId));
    const defined = this.#defined(userId);
    const names = this.#names(userId, defined, workspaceId);
    const connector = defined.find((entry) => names.get(entry.id) === slug(connectorSlug));
    if (connector) await this.#mayUse(userId, connector);
    const live = connector && this.#state(userId, connector.id);
    const prompt = live?.prompts.find((entry) => entry.name === name);
    if (!connector || !live?.client || !prompt) return undefined;
    const words = args.match(/"[^"]*"|\S+/g)?.map((word) => word.replace(/^"|"$/g, "")) ?? [];
    // The last argument takes whatever is left.
    const values = Object.fromEntries(prompt.arguments.map((argument, index) => [argument.name, index === prompt.arguments.length - 1 ? words.slice(index).join(" ") : (words[index] ?? "")]).filter(([, value]) => value));
    const missing = prompt.arguments.filter((argument) => argument.required && !values[argument.name]);
    if (missing.length) throw new UserError("invalid", `/${connectorSlug}:${name} needs: ${missing.map((argument) => argument.name).join(", ")}.`);
    const { client } = live;
    const result = await this.#asked(live, (signal) => client.getPrompt({ name, arguments: values }, { signal })).catch((error: unknown) => { throw this.#lapse(userId, connector, live, client, error) ?? error; });
    return result.messages.map((message) => (message.content.type === "text" ? message.content.text : message.content.type === "resource" && "text" in message.content.resource ? String(message.content.resource.text) : "")).filter(Boolean).join("\n\n");
  }
  async resources(userId: string, id: string): Promise<{ uri: string; name: string; description: string }[]> {
    const connector = this.#get(userId, id);
    await this.#mayUse(userId, connector);
    const live = this.#state(userId, id);
    const { client } = live;
    if (!client || !live.hasResources) return [];
    const list = await this.#asked(live, (signal) => client.listResources(undefined, { timeout: startLimit, signal })).catch((error: unknown) => { throw this.#lapse(userId, connector, live, client, error) ?? error; });
    return list.resources.slice(0, 1000).map((resource) => ({ uri: resource.uri, name: resource.title ?? resource.name, description: resource.description ?? "" }));
  }
  /** Every part of it that holds something, up to ten. */
  async readResource(userId: string, id: string, uri: string): Promise<{ name: string; bytes: Buffer }[]> {
    const parts = (await this.resourceContents(userId, id, uri)).map((part) => {
      const name = resourceName(part.uri || uri);
      return "text" in part ? { name: /\.\w{1,5}$/.test(name) ? name : `${name}.txt`, bytes: Buffer.from(part.text) } : { name, bytes: Buffer.from(part.blob, "base64") };
    }).filter(({ bytes }) => bytes.length > 0).slice(0, mostParts);
    if (!parts.length) throw new UserError("not-found", "That resource is empty.");
    return parts;
  }
  /** All that the server answers for this address. `given` is when it named the address itself: one that has become another service since is not asked. */
  async resourceContents(userId: string, id: string, uri: string, { signal, given }: { signal?: AbortSignal; given?: string } = {}): Promise<ReadResourceResult["contents"]> {
    const connector = this.#get(userId, id);
    await this.#mayUse(userId, connector);
    const { movedAt } = this.#choices(userId, id);
    if (given !== undefined && movedAt !== undefined && given <= movedAt) throw new ServerHeld(`The MCP server ${connector.stored.name} has another address since it gave this link, so the link is not read. Call the tool again for a new one.`);
    const live = this.#state(userId, id);
    const { client } = live;
    if (!client) throw this.#lapsed(userId, connector, live) ?? new UserError("unavailable", "That MCP server is not running.");
    // The address can say something about the person, so it is left out.
    if (connector.scope === "shared" && connector.stored.sharedCredential) this.#s.audit(userId, "used a shared MCP server", `${connector.stored.name}: a resource`);
    try {
      return (await this.#asked(live, (either) => client.readResource({ uri }, { timeout: 60_000, signal: either }), signal)).contents;
    } catch (error) {
      const cause = findCause(error);
      throw cause instanceof InsufficientScopeError ? this.#permissionMissing(userId, connector, live, cause) : this.#lapse(userId, connector, live, client, error) ?? error;
    }
  }
}

/** The library wraps failures; the reason is the innermost error that means something here. */
function findCause(error: unknown): unknown {
  for (let current = error, depth = 0; current && depth < 6; current = (current as { cause?: unknown }).cause, depth++) if (current instanceof HostNeeded || current instanceof UnauthorizedError || current instanceof InsufficientScopeError || current instanceof UserError) return current;
  let deepest = error;
  while (deepest instanceof Error && deepest.cause instanceof Error) deepest = deepest.cause;
  return deepest;
}
