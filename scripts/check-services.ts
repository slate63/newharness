/**
 * Compares the list of ready-made services with what each service says in public about its sign-in. A maintainer runs it by hand after a
 * change to the list: `node scripts/check-services.ts`, or with the ids of a few. It signs in to nothing, sends no key, and is no part
 * of the tests, because it asks the services themselves.
 */
import { discoverOAuthServerInfo } from "@modelcontextprotocol/client";
import { type ServiceEntry, services } from "../packages/core/src/connectors/services.ts";

/** A public server to ask, for an entry whose address the person gives. */
const examples: Record<string, string> = { gitlab: "gitlab.com" };
const limit = 20_000;
const problems: string[] = [];

/** As the server does it: with a time limit, and following no more than the platform does by itself. */
const ask = (input: string | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(limit) });
const list = (names: string[]) => names.join(", ") || "none";

async function check(entry: ServiceEntry): Promise<string[]> {
  if (entry.kind === "account") return ["not asked: an account says nothing in public"];
  const example = examples[entry.id] ?? "";
  if (entry.asksAddress && !example) return ["not asked: the person gives its address"];
  const wanted = entry.hosts.map((host) => host.replace("{host}", example));
  const signsIn = entry.ways.some(({ way }) => way === "register" || way === "own-app");
  const lines: string[] = [];
  const problem = (text: string) => { problems.push(`${entry.id}: ${text}`); lines.push(`  ! ${text}`); };
  const addresses = [...new Set([entry.address, ...entry.access.flatMap(({ address }) => address ?? [])])].map((address) => new URL(address.replace("{host}", example)));
  const needed = new Set(addresses.map(({ host }) => host));
  for (const address of addresses) {
    try {
      const { authorizationServerUrl, authorizationServerMetadata: about, resourceMetadata } = await discoverOAuthServerInfo(address, { fetchFn: ask });
      if (!about) {
        lines.push(`${address.href}: says nothing about a sign-in`);
        if (signsIn) problem("a sign-in is offered in the list, and the service describes none");
        continue;
      }
      if (signsIn) for (const each of [authorizationServerUrl, about.token_endpoint, about.registration_endpoint, "revocation_endpoint" in about ? about.revocation_endpoint : undefined]) if (typeof each === "string") needed.add(new URL(each).host);
      lines.push(`${address.href}: signs in at ${authorizationServerUrl}`, `  registers apps: ${about.registration_endpoint ? "yes" : "no"}`);
      if (!about.registration_endpoint && entry.ways.some(({ way }) => way === "register")) problem("the list says that the app registers itself, and the service offers no registration");
      const listed = [...(resourceMetadata?.scopes_supported ?? []), ...(about.scopes_supported ?? [])];
      const unknown = [...new Set(entry.access.flatMap(({ scopes }) => scopes))].filter((scope) => !listed.includes(scope));
      if (signsIn && unknown.length) problem(`permissions the service does not list: ${list(unknown)}`);
    } catch (error) {
      lines.push(`${address.href}: ${error instanceof Error ? error.message : String(error)}`);
      if (signsIn) problem("its sign-in could not be read");
    }
  }
  lines.push(`  hosts: ${list([...needed])}`);
  const missing = [...needed].filter((host) => !wanted.includes(host));
  const extra = wanted.filter((host) => !needed.has(host));
  if (missing.length) problem(`hosts missing in the list: ${list(missing)}`);
  if (extra.length) problem(`hosts in the list that nothing named: ${list(extra)}`);
  return lines;
}

const chosen = process.argv.slice(2);
for (const entry of services.filter(({ id }) => !chosen.length || chosen.includes(id))) console.log(`${entry.name} (${entry.id})\n${(await check(entry)).join("\n")}\n`);
console.log(problems.length ? `${problems.length} to look at:\n${problems.join("\n")}` : "Nothing to look at.");
