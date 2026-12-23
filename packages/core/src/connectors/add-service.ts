import { type AddedService, type Connector, type ConnectorTransport, type Params, type Service, ServerSettings } from "@newharness/protocol";
import { hostMatches } from "@newharness/nethelper";
import { isPrivateHost } from "../address/reach.ts";
import { notFound, UserError } from "../errors.ts";
import { hostPort } from "../models/connections.ts";
import type { Caller, Services } from "../server/services.ts";
import { readServerSettings, writeServerSettings } from "../storage/settings.ts";
import { hostAndPort, portOf } from "./config.ts";
import { appSecret } from "./manager.ts";
import { type ServiceEntry, services as entries } from "./services.ts";
import { returnAddress, wayBack } from "./sign-in.ts";

export type AddServiceInput = Params<"connectors.addService">;

const offline = "The server's offline switch is on, so nothing can be reached. An administrator can switch it off in the server settings.";
const noPersonal = "Personal MCP servers are not available yet.";
const noAccounts = "Accounts cannot be added yet.";
/** Stands for the host of an entry whose address the person gives. */
const asked = "{host}";

/** Those people may see: tried ones, and on a server that says so the others too. */
const offered = ({ config }: Services): ServiceEntry[] => entries.filter(({ checked }) => checked !== "" || config.untriedServices === true);
const mayAddOwn = (s: Services, { user }: Caller): boolean => user.role === "administrator" || s.features.has("personal-connectors");
/** The first of these hosts that this person may not have contacted. One without a port is reached at the port of https. */
const unlisted = (s: Services, { user }: Caller, hosts: readonly string[]): string | undefined => hosts.find((entry) => { const [host, port] = hostAndPort(entry); return !s.mayReach(user.id, host, port ?? 443); });
const mustAllow = (host: string) => `Your administrator has to allow ${host} first.`;

function blockedFor(s: Services, caller: Caller, { kind, hosts }: ServiceEntry): string {
  if (kind === "account") return noAccounts;
  if (!mayAddOwn(s, caller)) return noPersonal;
  if (s.settings().offline) return offline;
  const host = unlisted(s, caller, hosts.filter((each) => each !== asked));
  return host === undefined ? "" : mustAllow(host);
}
/** The list as this person sees it. What is only for the server, such as headers and permissions, stays here. Nothing is contacted. */
export function servicesFor(s: Services, caller: Caller): Service[] {
  const { origin } = caller;
  const places = { "{return}": returnAddress(origin, wayBack(origin, undefined)), "{origin}": origin };
  const fill = (text: string) => Object.entries(places).reduce((filled, [name, value]) => filled.replaceAll(name, value), text);
  return offered(s).map((entry) => {
    const { id, name, category, summary, kind, address, asksAddress, hosts, shareable, ways, access, reads, changes, sees, manageUrl, checked } = entry;
    return {
      id, name, category, summary, kind, address, asksAddress, hosts, shareable, reads, changes, sees, manageUrl, checked, blocked: blockedFor(s, caller, entry),
      ways: ways.map(({ way, steps, wanted }) => ({ way, wanted, steps: steps.map((step) => (step.copy === undefined ? step : { ...step, copy: fill(step.copy) })) })),
      access: access.map((each) => ({ id: each.id, title: each.title })),
    };
  });
}

/** Where the service is, from what the person typed: a name, with a scheme, a port or a folder when it is not where such a service usually is. */
function givenAddress(template: string, typed: string): URL {
  const refuse = () => new UserError("invalid", "That address is not valid. Use something like homeassistant.local or https://home.example.com.");
  const text = typed.trim();
  const usual = new URL(template.replace(asked, "usual.invalid"));
  const [, scheme, rest = ""] = /^([a-z][a-z0-9+.-]*:\/\/)?(.*)$/is.exec(text) ?? [];
  const url = URL.parse(`${scheme ?? `${usual.protocol}//`}${rest}`);
  if (!url || !/^https?:$/.test(url.protocol) || !/^([a-z0-9_.-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname) || url.username || url.password || /[\s?#$]/.test(rest)) throw refuse();
  // With another scheme it is not at its usual port either.
  if (!/^[^/]*:\d+(\/|$)/.test(rest) && url.protocol === usual.protocol) url.port = usual.port;
  const folder = url.pathname.replace(/\/+$/, "");
  url.pathname = folder.endsWith(usual.pathname) ? folder : folder + usual.pathname;
  return url;
}

/** What the way wants, and nothing else. No value is ever quoted. */
function readValues(way: ServiceEntry["ways"][number], given: Record<string, string>): Record<string, string> {
  const foreign = Object.keys(given).find((name) => !way.wanted.some((each) => each.name === name));
  if (foreign !== undefined) throw new UserError("invalid", "A value was given that this way of connecting does not use.");
  return Object.fromEntries(way.wanted.flatMap(({ name, title, required, initial }) => {
    const text = (given[name] ?? "").trim() || initial;
    if (!text && required) throw new UserError("invalid", `${title} is missing.`);
    // All of them travel in a header or an address. `$` in a client ID would name another value.
    if (!/^[\x21-\x7e]*$/.test(text) || (name === "client_id" && (text.length > 500 || text.includes("$"))) || (name === "email" && text.includes(":"))) throw new UserError("invalid", `${title} is not valid. Copy it again, without spaces.`);
    return text ? [[name, text]] : [];
  }));
}

type Plan = { transport: ConnectorTransport & { type: "remote" }; values: Record<string, string>; /** All it contacts. */ hosts: string[]; url: URL };
/** What will be saved, all of it from the list but for the address of a service at home and the values. */
function planFor(entry: ServiceEntry, input: AddServiceInput): Plan {
  const way = entry.ways.find((each) => each.way === input.way);
  const access = entry.access.find((each) => each.id === input.access);
  if (!way) throw new UserError("invalid", `${entry.name} cannot be connected in that way.`);
  if (!access) throw new UserError("invalid", `${entry.name} does not offer that access.`);
  if (!entry.asksAddress && input.address !== undefined) throw new UserError("invalid", `The address of ${entry.name} cannot be changed.`);
  const address = access.address ?? entry.address;
  const url = entry.asksAddress ? givenAddress(address, input.address ?? "") : new URL(address);
  if (way.way === "own-address" && url.protocol !== "https:") throw new UserError("refused", `Signing in to ${entry.name} needs an address there that starts with https://. Use a key instead.`);
  const { client_id: clientId = "", ...values } = readValues(way, input.values);
  const authorization: Record<string, string> = way.way !== "key" ? {} : { Authorization: entry.key === "basic" ? "Basic ${email}:${key}" : "Bearer ${key}" };
  const signsIn = way.way === "register" || way.way === "own-app" || way.way === "own-address";
  return {
    url, values, hosts: entry.hosts.map((host) => (host === asked ? url.host : host)),
    transport: {
      type: "remote", url: entry.asksAddress ? url.href : address, headers: { ...access.headers, ...authorization }, secretHeaders: [], clientId: way.way === "own-address" ? (entry.clientId ?? "") : clientId,
      ...(appSecret in values && { clientSecret: true }), ...(signsIn && access.scopes.length > 0 && { scopes: access.scopes }),
    },
  };
}

/** What the administrator's lists get besides, checked before anything is saved. */
function openings(s: Services, input: AddServiceInput, { url, hosts }: Plan, isAdministrator: boolean): { allowedPrivate: string[]; hostList: string[] } {
  const { allowedPrivate, hostList } = readServerSettings(s.db);
  const isClosed = isPrivateHost(url.hostname) && !allowedPrivate.some((entry) => hostMatches(entry, url.hostname, portOf(url)));
  if (isClosed && !isAdministrator) throw new UserError("refused", `${url.hostname} is on this server's private network. Ask the administrator to list it as allowed.`);
  if (isClosed && !input.allowPrivate) throw new UserError("refused", `${url.hostname} is a private address. Tick "Let the server reach this private address" to go on.`);
  const added = { allowedPrivate: isClosed ? [hostPort(url)] : [], hostList: input.offerToMembers ? [...new Set(hosts)].filter((host) => !hostList.includes(host)) : [] };
  if (!ServerSettings.shape.allowedPrivate.safeParse([...allowedPrivate, ...added.allowedPrivate]).success) throw new UserError("invalid", "The list of allowed private addresses is full, or this address is too long for it. Remove one you no longer need first.");
  if (!ServerSettings.shape.hostList.safeParse([...hostList, ...added.hostList]).success) throw new UserError("invalid", "The list of allowed hosts is full, or this address is too long for it. Remove one you no longer need first.");
  return added;
}
type Openings = ReturnType<typeof openings>;
/** Read again each time, so that what somebody else changed meanwhile stays. */
function open(s: Services, added: Openings): void {
  const { allowedPrivate, hostList } = readServerSettings(s.db);
  if (added.allowedPrivate.length || added.hostList.length) writeServerSettings(s.db, { allowedPrivate: [...new Set([...allowedPrivate, ...added.allowedPrivate])], hostList: [...new Set([...hostList, ...added.hostList])] });
}
function close(s: Services, added: Openings): void {
  const { allowedPrivate, hostList } = readServerSettings(s.db);
  if (added.allowedPrivate.length || added.hostList.length) writeServerSettings(s.db, { allowedPrivate: allowedPrivate.filter((entry) => !added.allowedPrivate.includes(entry)), hostList: hostList.filter((entry) => !added.hostList.includes(entry)) });
}

/** Saves a service of the list, agrees to the hosts that the list shows, sets its tools and switches it on. When any of that fails, nothing of it stays. */
export async function addService(s: Services, caller: Caller, input: AddServiceInput): Promise<AddedService> {
  const { user } = caller;
  const isAdministrator = user.role === "administrator";
  if (!isAdministrator && (input.scope === "shared" || input.offerToMembers || input.allowPrivate)) throw new UserError("refused", "Only an administrator can do this.");
  const entry = offered(s).find(({ id }) => id === input.serviceId);
  if (!entry) throw notFound("service");
  const blocked = blockedFor(s, caller, entry);
  if (blocked) throw new UserError(blocked === noPersonal || blocked === noAccounts ? "unavailable" : "refused", blocked);
  if (input.scope === "shared" && !entry.shareable) throw new UserError("invalid", `${entry.name} can only be added for yourself.`);
  const plan = planFor(entry, input);
  const added = openings(s, input, plan, isAdministrator);
  const { url, transport, values } = plan;
  // The host of the address counts with the port it is reached at, which is not always that of https.
  const host = isAdministrator || s.mayReach(user.id, url.hostname, portOf(url)) ? unlisted(s, caller, plan.hosts.filter((each) => each !== url.host)) : url.host;
  if (host !== undefined) throw new UserError("refused", mustAllow(host));

  // Each person signs in or gives a key of their own, also to one for everyone.
  const saved = await s.connectors.save(user.id, { name: input.name, scope: input.scope, transport, sharedCredential: false, values, serviceId: entry.id });
  let connector: Connector;
  try {
    open(s, added);
    await s.connectors.consent(user.id, saved.id, saved.consent, plan.hosts.filter((each) => each !== url.host));
    if (input.readWithoutAsking) for (const tool of entry.quietTools) s.connectors.setTool(user.id, saved.id, tool, "allow");
    connector = await s.connectors.enable(user.id, saved.id, true);
  } catch (error) {
    close(s, added);
    await s.connectors.delete(user.id, saved.id);
    throw error;
  }
  if (input.scope === "shared") s.accounts.audit(user.username, "added a shared MCP server", connector.name);
  for (const each of added.allowedPrivate) s.accounts.audit(user.username, "allowed a private address", each);
  if (added.hostList.length) s.accounts.audit(user.username, "changed server settings", `hostList: ${added.hostList.join(", ")}`);
  return { connector, parts: [], certificate: null };
}
