import { accountHosts, type AddedService, type Connector, type ConnectorDraft, type ConnectorTransport, type Params, type Service, serverSlug, serviceAddress, ServerSettings } from "@newharness/protocol";
import { hostMatches } from "@newharness/nethelper";
import { isPrivateHost } from "../address/reach.ts";
import { notFound, UserError } from "../errors.ts";
import { hostPort } from "../models/connections.ts";
import { isAtHome, needsPassword } from "../personal/account-rules.ts";
import { accountsOf, accountTools, offeredTools } from "../personal/account-server.ts";
import { accountFrom, furtherHosts } from "../personal/account-values.ts";
import { askNextcloud, beginNextcloud, forgetNextcloud, type Granted, nextcloudOf } from "../personal/nextcloud.ts";
import { tryAccount, whileOpen } from "../personal/try-account.ts";
import type { Caller, Services } from "../server/services.ts";
import { readServerSettings, writeServerSettings } from "../storage/settings.ts";
import { hostAndPort, portOf } from "./config.ts";
import { appSecret } from "./manager.ts";
import { nextcloudId, type ServiceEntry, services as entries } from "./services.ts";
import { returnAddress, wayBack } from "./sign-in.ts";

export type AddServiceInput = Params<"connectors.addService">;

const offline = "The server's offline switch is on, so nothing can be reached. An administrator can switch it off in the server settings.";
const noPersonal = "Personal MCP servers are not available yet.";
/** Stands for the host of an entry whose address the person gives. */
const asked = "{host}";

/** Those people may see: tried ones, and on a server that says so the others too. */
const offered = ({ config }: Services): ServiceEntry[] => entries.filter(({ checked }) => checked !== "" || config.untriedServices === true);
const mayAddOwn = (s: Services, { user }: Caller): boolean => user.role === "administrator" || s.features.has("personal-connectors");
/** The first of these hosts that this person may not have contacted. One without a port is reached at the port of https. */
const unlisted = (s: Services, { user }: Caller, hosts: readonly string[]): string | undefined => hosts.find((entry) => { const [host, port] = hostAndPort(entry); return !s.mayReach(user.id, host, port ?? 443); });
const mustAllow = (host: string) => `Your administrator has to allow ${host} first.`;

function blockedFor(s: Services, caller: Caller, { hosts }: ServiceEntry): string {
  if (!mayAddOwn(s, caller)) return noPersonal;
  if (s.settings().offline) return offline;
  const host = unlisted(s, caller, hosts.filter((each) => each !== asked));
  return host === undefined ? "" : mustAllow(host);
}
/** Names an entry only to those who find it in their list. Others are told how it goes without one. */
export function withListed(s: Services, draft: ConnectorDraft): ConnectorDraft {
  const { instead } = draft;
  if (!instead?.serviceId || offered(s).some(({ id }) => id === instead.serviceId)) return draft;
  return { ...draft, instead: { serviceId: null, text: `${instead.text} Add it by the address for MCP that stands in the help pages of the service.` } };
}
/** The list as this person sees it. What is only for the server, such as headers and permissions, stays here. Nothing is contacted. */
export function servicesFor(s: Services, caller: Caller): Service[] {
  const { origin } = caller;
  const places = { "{return}": returnAddress(origin, wayBack(origin, undefined)), "{origin}": origin };
  const fill = (text: string) => Object.entries(places).reduce((filled, [name, value]) => filled.replaceAll(name, value), text);
  return offered(s).map((entry) => {
    const { id, name, category, summary, kind, address, asksAddress, hosts, shareable, ways, access, reads, changes, sees, manageUrl, checked, quietTools } = entry;
    return {
      id, name, category, summary, kind, address, asksAddress, hosts, shareable, reads, changes, sees, manageUrl, checked, quiet: kind === "account" || quietTools.length > 0, blocked: blockedFor(s, caller, entry),
      ways: ways.map(({ way, steps, wanted }) => ({ way, wanted, steps: steps.map((step) => (step.copy === undefined ? step : { ...step, copy: fill(step.copy) })) })),
      access: access.map((each) => ({ id: each.id, title: each.title })),
    };
  });
}

/** Where the service is, from what the person typed. */
function givenAddress(template: string, typed: string): URL {
  const url = serviceAddress(template, typed);
  if (!url) throw new UserError("invalid", "That address is not valid. Use something like homeassistant.local or https://home.example.com.");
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
function openings(s: Services, input: Pick<AddServiceInput, "allowPrivate" | "offerToMembers">, places: readonly string[], hosts: readonly string[], isAdministrator: boolean): { allowedPrivate: string[]; hostList: string[] } {
  const { allowedPrivate, hostList } = readServerSettings(s.db);
  const closed = places.filter((place) => { const [host, port = 443] = hostAndPort(place); return isPrivateHost(host) && !allowedPrivate.some((entry) => hostMatches(entry, host, port)); });
  const [first] = closed.map((place) => hostAndPort(place)[0]);
  if (first !== undefined && !isAdministrator) throw new UserError("refused", `${first} is on this server's private network. Ask the administrator to list it as allowed.`);
  if (first !== undefined && !input.allowPrivate) throw new UserError("refused", `${first} is a private address. Tick "Let the server reach this private address" to go on.`);
  const added = { allowedPrivate: closed, hostList: input.offerToMembers ? [...new Set(hosts)].filter((host) => !hostList.includes(host)) : [] };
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
  if (blocked) throw new UserError(blocked === noPersonal ? "unavailable" : "refused", blocked);
  if (entry.kind === "account") return await addAccount(s, caller, entry, input);
  if (input.scope === "shared" && !entry.shareable) throw new UserError("invalid", `${entry.name} can only be added for yourself.`);
  const plan = planFor(entry, input);
  const added = openings(s, input, [hostPort(plan.url)], plan.hosts, isAdministrator);
  const { url, transport, values } = plan;
  // The host of the address counts with the port it is reached at, which is not always that of https.
  const host = isAdministrator || s.mayReach(user.id, url.hostname, portOf(url)) ? unlisted(s, caller, plan.hosts.filter((each) => each !== url.host)) : url.host;
  if (host !== undefined) throw new UserError("refused", mustAllow(host));

  // Each person signs in or gives a key of their own, also to one for everyone.
  const saved = await s.connectors.save(user.id, { name: input.name, scope: input.scope, transport, sharedCredential: false, values, serviceId: entry.id });
  return { connector: await begin(s, caller, saved, { added, hosts: plan.hosts.filter((each) => each !== url.host), quiet: input.readWithoutAsking ? entry.quietTools : [] }), parts: [], certificate: null };
}
/** Agrees to what was saved and switches it on, or removes it again. */
async function begin(s: Services, { user }: Caller, saved: Connector, { added, hosts, quiet }: { added: Openings; hosts: string[]; quiet: string[] }): Promise<Connector> {
  let connector: Connector;
  try {
    open(s, added);
    await s.connectors.consent(user.id, saved.id, saved.consent, hosts);
    if (quiet.length) s.connectors.allowOnceReady(user.id, saved.id, quiet);
    connector = await s.connectors.enable(user.id, saved.id, true);
  } catch (error) {
    close(s, added);
    await s.connectors.delete(user.id, saved.id);
    throw error;
  }
  if (saved.scope === "shared") s.accounts.audit(user.username, "added a shared MCP server", connector.name);
  for (const each of added.allowedPrivate) s.accounts.audit(user.username, "allowed a private address", each);
  if (added.hostList.length) s.accounts.audit(user.username, "changed server settings", `hostList: ${added.hostList.join(", ")}`);
  return connector;
}

/** Tries every part of an account and saves those that work. Until then its hosts are open for the trial alone. */
async function addAccount(s: Services, caller: Caller, entry: ServiceEntry, input: AddServiceInput): Promise<AddedService> {
  const { user } = caller;
  const isAdministrator = user.role === "administrator";
  if (input.scope === "shared") throw new UserError("invalid", "An account is always yours alone.");
  const way = entry.ways.find((each) => each.way === input.way);
  if (!way) throw new UserError("invalid", `${entry.name} cannot be connected in that way.`);
  if (!entry.access.some(({ id }) => id === input.access)) throw new UserError("invalid", `${entry.name} does not offer that access.`);
  if (!entry.asksAddress && input.address !== undefined) throw new UserError("invalid", `The address of ${entry.name} cannot be changed.`);
  // Said before anybody is contacted, and looked at again when it is saved.
  if (s.connectors.list(user.id).some(({ name, workspaceId }) => !workspaceId && serverSlug(name) === serverSlug(input.name))) throw new UserError("conflict", "Another MCP server has that name.");
  const allowed = (places: readonly string[], hosts: readonly string[]): Openings => {
    const added = openings(s, input, places, hosts, isAdministrator);
    const host = unlisted(s, caller, hosts);
    if (host !== undefined) throw new UserError("refused", mustAllow(hostAndPort(host)[0]));
    return added;
  };

  const { waitId = "" } = input.values;
  let nextcloud: ({ base: URL } & Granted) | undefined;
  if (entry.id === nextcloudId) {
    const base = nextcloudOf(s, user.id, waitId), hosts = [hostPort(base)];
    if (input.address !== undefined && givenAddress(entry.address, input.address).href !== base.href) throw new UserError("invalid", "You signed in at another address. Start again with this one.");
    nextcloud = { base, ...await whileOpen(s, { hosts, home: allowed(hosts, hosts).allowedPrivate }, () => askNextcloud(s, user.id, waitId)) };
  }
  const definition = accountFrom(entry, way, input.values, nextcloud);
  const { allowedPrivate: home } = allowed(accountHosts(definition.transport), definition.hosts);
  const accounts = accountsOf(s);
  const { transport, parts, certificate } = await whileOpen(s, { hosts: definition.hosts, home }, () => tryAccount((each) => accounts.openTrial(user.id, each), definition));
  if (!transport || certificate) return { connector: null, parts, certificate };

  const further = furtherHosts(entry, transport), hosts = accountHosts(transport);
  const added = allowed(hosts, [...hosts, ...further]);
  const values = { ...(needsPassword(transport) && { password: definition.password }), ...(transport.calendar?.link && definition.calendarLink !== undefined && { calendar_link: definition.calendarLink }) };
  const saved = await s.connectors.save(user.id, { name: input.name, scope: "personal", transport, values, serviceId: entry.id });
  const connector = await begin(s, caller, saved, { added, hosts: further, quiet: input.readWithoutAsking ? offeredTools(accountTools, transport).filter(({ quiet }) => quiet).map(({ name }) => name) : [] });
  if (nextcloud) forgetNextcloud(s, waitId);
  return { connector, parts, certificate: null };
}

/** Asks a Nextcloud for its page to agree on. Its host is open only for that. */
export async function startNextcloud(s: Services, caller: Caller, { address, allowPrivate }: Params<"connectors.nextcloudStart">): Promise<{ url: string; waitId: string }> {
  const { user } = caller;
  const isAdministrator = user.role === "administrator";
  if (!isAdministrator && allowPrivate) throw new UserError("refused", "Only an administrator can do this.");
  const entry = offered(s).find(({ id }) => id === nextcloudId);
  if (!entry) throw notFound("service");
  const blocked = blockedFor(s, caller, entry);
  if (blocked) throw new UserError(blocked === noPersonal ? "unavailable" : "refused", blocked);
  const base = givenAddress(entry.address, address), hosts = [hostPort(base)];
  if (base.protocol === "http:" && !isAtHome(base.hostname)) throw new UserError("refused", `${base.hostname} is not in your home network, so nothing is sent there without encryption. Use an address that starts with https://.`);
  const { allowedPrivate: home } = openings(s, { allowPrivate }, hosts, hosts, isAdministrator);
  if (unlisted(s, caller, hosts) !== undefined) throw new UserError("refused", mustAllow(base.hostname));
  return await whileOpen(s, { hosts, home }, () => beginNextcloud(s, user.id, base));
}
