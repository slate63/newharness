import { isPrivateAddress } from "./addresses.ts";

/** One value per row of the egress table in the spec. */
export type Purpose = "model" | "download" | "package" | "connector" | "sandbox" | "git" | "update";

export type EgressPolicy = {
  /** Stops every route to the internet; listed private model connections keep working. */
  offline: boolean;
  /** Private `host` or `host:port` entries the administrator has listed. */
  allowedPrivate: string[];
  /** Hosts each purpose may reach: `host`, `host:port` or `*.suffix`. */
  hosts: Partial<Record<Purpose, string[]>>;
};

export const closedPolicy: EgressPolicy = { offline: true, allowedPrivate: [], hosts: {} };

export type EgressRequest = { purpose: Purpose; user: string; host: string; port: number };
export type Decision = { allowed: true; addresses: readonly string[] } | { allowed: false; reason: string };

export function hostMatches(entry: string, host: string, port: number): boolean {
  const wanted = entry.toLowerCase();
  const name = host.toLowerCase().replace(/\.$/, "");
  if (wanted.startsWith("*.")) return name.endsWith(wanted.slice(1));
  return wanted === name || wanted === `${name}:${port}` || wanted === `[${name}]:${port}`;
}

/** Decides one connection from its already-resolved addresses, so the name cannot resolve differently afterwards. */
export function decide(policy: EgressPolicy, request: EgressRequest, addresses: readonly string[]): Decision {
  const { host, port, purpose } = request;
  if (!(policy.hosts[purpose] ?? []).some((entry) => hostMatches(entry, host, port))) {
    return { allowed: false, reason: `${host}:${port} is not an enabled route for ${purpose === "connector" ? "an MCP server" : purpose}` };
  }
  if (addresses.length === 0) return { allowed: false, reason: `${host} could not be resolved` };
  const listed = policy.allowedPrivate.some((entry) => hostMatches(entry, host, port));
  for (const address of addresses) {
    const isPrivate = isPrivateAddress(address);
    if (isPrivate && !listed) {
      return { allowed: false, reason: `${host} is a private address the administrator has not listed` };
    }
    if (!isPrivate && policy.offline) return { allowed: false, reason: "the server's offline switch is on" };
    if (policy.offline && purpose !== "model") return { allowed: false, reason: "the server's offline switch is on" };
  }
  return { allowed: true, addresses };
}
