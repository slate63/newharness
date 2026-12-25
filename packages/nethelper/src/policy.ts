import { isPrivateAddress } from "./addresses.ts";

/** Everything the server may open a connection for, one for each way out. A purpose reaches nothing until it is given hosts. */
export const purposes = [
  "model", "connector", "git", "sandbox", "package", "update", "search", "web", "certificate", "notify", "hook", "plugin", "feed", "server", "browser", "registry",
] as const;
export type Purpose = (typeof purposes)[number];

/** Whether listing a private address opens it for a purpose. "own": only when it is listed for that purpose itself. "never": for these every host is a public one, so a name that leads to a private address is a mistake or a trap. */
export const reachesPrivate: Record<Purpose, "listed" | "own" | "never"> = {
  model: "listed", connector: "listed", git: "listed", sandbox: "listed", package: "listed", update: "listed", search: "listed", web: "never", certificate: "never",
  notify: "own", hook: "listed", plugin: "listed", feed: "listed", server: "listed", browser: "never", registry: "listed",
};

/** How a refusal names a purpose, where its own name would not be understood. */
const words: Partial<Record<Purpose, string>> = { connector: "an MCP server", web: "a web page", certificate: "a certificate", notify: "notifications", browser: "the browser window", registry: "the registry of MCP servers" };
const webPorts = [80, 443];

export type EgressPolicy = {
  /** Stops every route to the internet; listed private model connections keep working, and so does the way of a runner to its server. */
  offline: boolean;
  /** Private `host` or `host:port` entries the administrator has listed. */
  allowedPrivate: string[];
  /** Private entries that count for one purpose alone. */
  privateFor: Partial<Record<Purpose, string[]>>;
  /** Hosts each purpose may reach: `host`, `host:port`, `*.suffix` or `*.suffix:port`, and for `web` also `*`, any public host. */
  hosts: Partial<Record<Purpose, string[]>>;
};

export const closedPolicy: EgressPolicy = { offline: true, allowedPrivate: [], privateFor: {}, hosts: {} };

export type EgressRequest = { purpose: Purpose; user: string; host: string; port: number };
export type Decision = { allowed: true; addresses: readonly string[] } | { allowed: false; reason: string };

export function hostMatches(entry: string, host: string, port: number): boolean {
  const wanted = entry.toLowerCase();
  const name = host.toLowerCase().replace(/\.$/, "");
  if (wanted.startsWith("*.")) {
    const [suffix = "", only] = wanted.slice(1).split(":");
    return name.endsWith(suffix) && (only === undefined || only === String(port));
  }
  return wanted === name || wanted === `${name}:${port}` || wanted === `[${name}]:${port}`;
}

/** What goes on while offline: models at listed private addresses, and the way of a runner to its server, which nothing but the runner itself has. */
const goesOn: ReadonlySet<Purpose> = new Set(["model", "server"]);
const offlineReason = "the server's offline switch is on";

/** Refuses what no address could change, so that a name nobody may reach is never looked up: looking it up would already tell the name server. */
export function refuseUnresolved(policy: EgressPolicy, request: EgressRequest): Extract<Decision, { allowed: false }> | undefined {
  const { host, port, purpose } = request;
  if (!(policy.hosts[purpose] ?? []).some((entry) => (entry === "*" && purpose === "web") || hostMatches(entry, host, port))) {
    return { allowed: false, reason: `${host}:${port} is not an enabled route for ${words[purpose] ?? purpose}` };
  }
  if (purpose === "web" && !webPorts.includes(port)) return { allowed: false, reason: `port ${port} is not one that web pages are opened on` };
  if (policy.offline && !goesOn.has(purpose)) return { allowed: false, reason: offlineReason };
  return undefined;
}

/** Decides one connection from its already-resolved addresses, so the name cannot resolve differently afterwards. */
export function decide(policy: EgressPolicy, request: EgressRequest, addresses: readonly string[]): Decision {
  const { host, port, purpose } = request;
  const refused = refuseUnresolved(policy, request);
  if (refused) return refused;
  if (addresses.length === 0) return { allowed: false, reason: `${host} could not be resolved` };
  const reach = reachesPrivate[purpose];
  const entries = { listed: [...policy.allowedPrivate, ...(policy.privateFor[purpose] ?? [])], own: policy.privateFor[purpose] ?? [], never: [] }[reach];
  const listed = entries.some((entry) => hostMatches(entry, host, port));
  for (const address of addresses) {
    const isPrivate = isPrivateAddress(address);
    if (isPrivate && !listed) {
      const word = words[purpose] ?? purpose;
      const why = { listed: " the administrator has not listed", own: ` the administrator has not listed for ${word}`, never: `, which is never opened for ${word}` }[reach];
      return { allowed: false, reason: `${host} is a private address${why}` };
    }
    if (!isPrivate && policy.offline && purpose !== "server") return { allowed: false, reason: offlineReason };
  }
  return { allowed: true, addresses };
}
