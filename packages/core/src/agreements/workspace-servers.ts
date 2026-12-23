import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Connector, ConnectorDraft, ConnectorTransport, WorkspaceServer } from "@newharness/protocol";
import { cleanName, expand, type FileEntry, fileLimits, looksSecret, namesWorkspace, packageRunner, portOf, readEntries, tooLarge, unusable, variables } from "../connectors/config.ts";
import type { ConnectorSource } from "../connectors/manager.ts";
import { UserError } from "../errors.ts";
import { readable } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { readInside } from "../workspace/local.ts";
import { Agreements } from "./agreements.ts";

/** The kinds of agreement for a server that a workspace's file names, and for one the person does not want. */
export const agreedServer = "mcp-file";
export const declinedServer = "mcp-file-no";
export const subjectOf = (workspaceId: string, key: string): string => `${workspaceId}/${key}`;

const fromFile = "a value from the file";
const youGive = "you give this";

const pairsOf = (transport: ConnectorTransport) => Object.entries(transport.type === "remote" ? transport.headers : transport.environment);
/** The variables that fill a header or variable with a secret-looking name. Each is as secret as what it fills, whatever its own name is. */
const fillSecrets = (transport: ConnectorTransport) => new Set(pairsOf(transport).filter(([name]) => looksSecret(name)).flatMap(([, value]) => variables(value).map((variable) => variable.name)));
/** What a workspace's file says of a server, as it may leave the server: without the values that look secret. The command itself and the package it fetches stay as they are, because a person has to see what would run. */
export function safeTransport(transport: ConnectorTransport): ConnectorTransport {
  const pairs = pairsOf(transport);
  const inSecrets = fillSecrets(transport);
  const isSecret = (name: string) => looksSecret(name) || inSecrets.has(name);
  const withoutDefaults = (text: string) => text.replace(/\$\{([A-Za-z_][\w.]*):-([^}]+)\}/g, (whole, name: string) => (isSecret(name) ? `\${${name}:-${fromFile}}` : whole));
  // Of a value that looks secret, only whether the file holds a part of it.
  const safeValue = (name: string, value: string) => {
    if (!looksSecret(name)) return withoutDefaults(value);
    const own = value.replace(/\$\{[A-Za-z_]\w*(?::-([^}]*))?\}/g, (_whole, fallback?: string) => fallback ?? "").trim();
    return /^(?:bearer|basic|token)?$/i.test(own) ? value : fromFile;
  };
  const safe = Object.fromEntries(pairs.map(([name, value]) => [name, safeValue(name, value)]));
  if (transport.type === "remote") return { ...transport, url: withoutDefaults(transport.url), headers: safe };
  const run = packageRunner(transport.command, transport.args);
  const runs = (part: string) => run !== undefined && [run.name, run.program].some((name) => name !== "" && (part === name || part.endsWith(`=${name}`)));
  return { ...transport, args: transport.args.map((part) => (runs(part) ? part : withoutDefaults(part))), environment: safe };
}
/** The same of a whole draft. Of a value it wants, only whether the file holds one. */
export function withoutSecrets(draft: ConnectorDraft): ConnectorDraft {
  const inSecrets = fillSecrets(draft.transport);
  const wanted = draft.wanted.map((value) => {
    const secret = value.secret || inSecrets.has(value.name);
    return secret && value.initial ? { ...value, secret, initial: "", required: false } : { ...value, secret };
  });
  return { ...draft, wanted, transport: safeTransport(draft.transport) };
}

/** On one line, and with a sign for each character that nobody sees. */
const onOneLine = (text: string) => text.replace(/[^\x20-\x7e]/gu, (sign) => (!/[\n\t]/.test(sign) && readable(sign) === sign ? sign : `\\u{${(sign.codePointAt(0) as number).toString(16)}}`));
const word = (part: string) => (/^[\w@%+=:,./${}~-]+$/.test(part) ? part : JSON.stringify(part));
/** Everything a person agrees to when they add the server, one fact to a line, and never a value that looks secret. */
export function shownEntry(draft: ConnectorDraft): string {
  const { transport, wanted } = withoutSecrets(draft);
  const [kind, pairs, secret] = transport.type === "remote" ? ["Header", transport.headers, transport.secretHeaders] as const : ["Variable", transport.environment, transport.secretEnvironment] as const;
  const required = new Set(wanted.filter((value) => value.required).map(({ name }) => name));
  const named = new Set(secret);
  return [
    transport.type === "remote" ? `Remote ${transport.url}` : `Program ${[transport.command, ...transport.args].map(word).join(" ")}`,
    ...Object.entries(pairs).map(([name, value]) => `${kind} ${name}: ${looksSecret(name) && value !== fromFile ? youGive : value}`),
    ...secret.map((name) => `${kind} ${name}: ${required.has(name) ? youGive : fromFile}`),
    ...wanted.filter(({ name }) => !named.has(name)).map(({ name }) => `Value ${name}: ${required.has(name) ? youGive : "you can change this"}`),
  ].map(onOneLine).join("\n");
}

const shells = new Set(["sh", "bash", "dash", "zsh"]);
/** Variables that make a program load other code than its own. */
const loaders = new Set(["NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "LD_PRELOAD", "LD_LIBRARY_PATH", "BASH_ENV", "ENV", "PATH", "PERL5LIB", "PERL5OPT", "RUBYLIB", "RUBYOPT"]);
/** What a command may have once its values are filled in. A short file can name a long value very often, and each `=` is looked at. */
const commandLimits = { characters: 20_000, signs: 20 };
const programOf = (command: string) => command.split("/").at(-1) ?? "";
/** An address is no path. One that climbs up is: a program that takes it for a file would get out of its folder with it. */
const isAddress = (text: string) => /^[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*$/i.test(text) && !/(?:^|\/)\.\.(?:\/|$)/.test(text);
const isScopedPackage = (text: string) => /^@[a-z0-9_][\w.-]*\/[a-z0-9_][\w.-]*(?:@[\w.^~*-]+)?$/i.test(text);
/** An argument, and what follows each `=` in it. */
function piecesOf(argument: string): string[] {
  const pieces = [argument];
  for (let rest = argument; pieces.length <= commandLimits.signs && !isAddress(rest) && rest.includes("=");) pieces.push(rest = rest.slice(rest.indexOf("=") + 1));
  return pieces;
}
function isThere(folder: string, name: string): boolean {
  try { return lstatSync(join(folder, name), { throwIfNoEntry: false }) !== undefined; } catch (error) { return !["ENAMETOOLONG", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""); }
}
/** Whether a text leads into the workspace, by its form alone or because there is something of that name. */
function leadsInside(text: string, workspace: Mount, isPackage: boolean): boolean {
  if (!text) return false;
  if (text.includes(workspace.inside) || /(?:^|[^a-z])file:/i.test(text)) return true;
  if (isAddress(text)) return false;
  // Any workspace, and any way to write the path. A renamed one would fit later.
  if (/\/folders(?![\w.-])/.test(text) || /^(?:\.{1,2}|~)(?:\/|$)/.test(text)) return true;
  const start = text.split("=")[0] as string;
  if (!text.startsWith("/") && start.includes("/") && !(isPackage && isScopedPackage(text))) return true;
  return !text.startsWith("/") && isThere(workspace.host, text);
}

/** Where a workspace is on this computer, and where a program sees it. */
export type Mount = { host: string; inside: string };
/**
 * Why a program from a workspace's file cannot be added or started, or "". The assistant can write in the workspace, so nothing that the
 * person agreed to may run a file from there. This looks at what the entry says, because the file can be made later.
 */
export function problemOf(draft: ConnectorDraft, workspace: Mount): string {
  const { transport } = draft;
  if (transport.type !== "program") return "";
  const parts = [transport.command, ...transport.args];
  const folder = Object.fromEntries(parts.flatMap(variables).filter(({ name }) => namesWorkspace(name)).map(({ name }) => [name, workspace.inside]));
  const first = Object.fromEntries(draft.wanted.filter(({ initial }) => initial).map(({ name, initial }) => [name, initial]));
  // A default counts where it stands. Once saved, the first one of a name counts everywhere.
  for (const values of [folder, { ...first, ...folder }]) {
    const filled: string[] = [];
    let characters = 0;
    for (const part of parts) {
      const text = expand(part, values);
      characters += text.length;
      if (characters > commandLimits.characters || piecesOf(text).length > commandLimits.signs) return unusable;
      filled.push(text);
    }
    const [command = "", ...args] = filled;
    const loader = [...Object.keys(transport.environment), ...transport.secretEnvironment, ...args.filter((part) => part.includes("=")).map((part) => part.split("=")[0] as string)].find((name) => loaders.has(name));
    if (loader) return `It sets ${loader}, which can make it load other code. Add it yourself on the MCP screen if you want that.`;
    const shell = shells.has(programOf(command)) || (programOf(command) === "env" && args.some((part) => shells.has(programOf(part))));
    const run = packageRunner(command, args);
    const packageAt = run ? args.findIndex((part) => piecesOf(part).includes(run.name)) : -1;
    if (shell || leadsInside(command, workspace, false) || args.some((part, index) => piecesOf(part).some((piece) => leadsInside(piece, workspace, index === packageAt && piece === run?.name)))) {
      return "It runs a file from this workspace, which the assistant can change. Add it yourself on the MCP screen if you want that.";
    }
  }
  return "";
}

/** The file in the root of the workspace. Undefined without one; a link, a folder and a pipe are none. */
export function readServerFile(folder: string): string | undefined {
  const path = join(folder, ".mcp.json");
  if ((lstatSync(path, { throwIfNoEntry: false })?.size ?? 0) > fileLimits.bytes) throw tooLarge();
  const bytes = readInside(folder, path);
  return bytes && Buffer.from(bytes).toString("utf8");
}

/** Where a workspace is, and the path under which an MCP server sees it. */
export const mountOf = (s: Pick<Services, "workspaceManager">, space: UserSpace, id: string): Mount => ({ host: s.workspaceManager.folder(space, id), inside: `/folders/${s.workspaceManager.name(space, id).replace(/[^\w.-]+/g, "-")}` });

/** Why an entry cannot be used here, as the page of the workspace says it, or "". */
function blockedHere(s: Services, space: UserSpace, id: string, draft: ConnectorDraft, mount: Mount): string {
  const sandbox = s.sandbox();
  if (draft.transport.type === "program" && !sandbox.available) return `Programs cannot run on this server: ${sandbox.reason}`;
  return (draft.transport.type === "program" && s.workspaceManager.programRefusal(space, id)) || problemOf(draft, mount);
}

/** What the file of a workspace offers this person, and what became of it. Nothing is read before they trust the workspace, and nothing starts or is asked by listing it. */
export function workspaceServers(s: Services, space: UserSpace, id: string): { problem: string; servers: WorkspaceServer[] } {
  if (!s.workspaceManager.trusted(space, id)) return { problem: "", servers: [] };
  const mount = mountOf(s, space, id);
  let entries: FileEntry[];
  try { entries = readEntries(readServerFile(mount.host) ?? "{}"); } catch (error) {
    if (error instanceof UserError) return { problem: error.message, servers: [] };
    throw error;
  }
  const agreements = new Agreements(space.db);
  const added = new Map(s.connectors.ofWorkspace(space.id, id).map((each) => [each.source.key, each]));
  const offered = entries.map(({ key, hash, draft, problem }): WorkspaceServer => {
    const before = added.get(key);
    added.delete(key);
    const known = { key, hash, agreed: before?.source.shown ?? "", connectorId: before?.id ?? null };
    if (!draft) return { ...known, state: "invalid", problem, draft, consent: "" };
    const shown = { ...known, draft: withoutSecrets(draft), consent: shownEntry(draft) };
    const blocked = blockedHere(s, space, id, draft, mount);
    if (blocked) return { ...shown, state: "blocked", problem: blocked };
    const subject = subjectOf(id, key);
    if (before && agreements.agreed(agreedServer, subject, hash)) return { ...shown, state: "added", problem: "" };
    if (agreements.agreed(declinedServer, subject, hash)) return { ...shown, state: "declined", problem: "" };
    return before ? { ...shown, state: "changed", problem: `${cleanName(key)} changed in this workspace. Look at it before it is used again.` } : { ...shown, state: "new", problem: "" };
  });
  const removed = [...added.values()].map(({ id: connectorId, source: { key, shown } }): WorkspaceServer => ({ key, hash: "", state: "removed", problem: `${cleanName(key)} is no longer in this workspace's file.`, draft: null, consent: "", agreed: shown, connectorId }));
  return { problem: "", servers: [...offered, ...removed] };
}

type Shown = { id: string; key: string; hash: string };
/** The entry a person looked at, read from the file again. Refused when it is not the same any more. */
function entryShown(s: Services, space: UserSpace, { id, key, hash }: Shown): FileEntry {
  if (!s.workspaceManager.trusted(space, id)) throw new UserError("refused", "Trust this workspace first. Its MCP servers are not read before.");
  const entry = readEntries(readServerFile(s.workspaceManager.folder(space, id)) ?? "{}").find((each) => each.key === key);
  if (entry?.hash !== hash) throw new UserError("conflict", `${cleanName(key)} changed in this workspace. Look at it before you add it.`);
  return entry;
}
/** The person agrees to this entry: it is saved as the file has it now, and switched on. */
export async function addServer(s: Services, space: UserSpace, shown: Shown & { values: Record<string, string> }): Promise<Connector> {
  const { id, key, hash, values: given } = shown;
  // Never what the page sends back: that has no secret values, and could be something else.
  const { draft, problem } = entryShown(s, space, shown);
  const refusal = draft ? blockedHere(s, space, id, draft, mountOf(s, space, id)) : problem;
  if (!draft || refusal) throw new UserError("refused", refusal);
  const { name, transport, wanted } = draft;
  const url = transport.type === "remote" ? new URL(transport.url) : undefined;
  if (url && !s.mayReach(space.id, url.hostname, portOf(url))) throw new UserError("refused", `${url.hostname} is not on the administrator's list of hosts. Ask them to add it.`);
  const secret = new Set(withoutSecrets(draft).wanted.filter((value) => value.secret).map((value) => value.name));
  const values = Object.fromEntries(wanted.flatMap((value) => {
    const text = (Object.hasOwn(given, value.name) && given[value.name]) || (secret.has(value.name) ? value.initial : "");
    return text ? [[value.name, text]] : [];
  }));
  const agreements = new Agreements(space.db);
  const subject = subjectOf(id, key);
  const before = s.connectors.ofWorkspace(space.id, id).find((each) => each.source.key === key);
  // Whatever happens in between, nothing that was agreed to earlier can stand for what is saved now.
  agreements.forget(agreedServer, subject);
  const saved = await s.connectors.save(space.id, { ...(before && { id: before.id }), name, scope: "personal", transport, values, source: { kind: "workspace", id, key, shown: shownEntry(draft) } });
  // The workspace can have been deleted meanwhile, and its servers with it.
  const { consent } = s.connectors.describe(space.id, saved.id);
  agreements.agree(agreedServer, subject, hash);
  agreements.forget(declinedServer, subject);
  // Without hosts, so that those allowed for an earlier sign-in go.
  await s.connectors.consent(space.id, saved.id, consent);
  return s.connectors.enable(space.id, saved.id, true);
}
/** The person does not want this entry, until it changes. */
export function declineServer(s: Services, space: UserSpace, shown: Shown): void {
  entryShown(s, space, shown);
  new Agreements(space.db).agree(declinedServer, subjectOf(shown.id, shown.key), shown.hash);
}
/** Removes the servers of a workspace that is gone, their secrets, and all that was agreed to there. */
export async function forgetServers(s: Services, space: UserSpace, id: string): Promise<void> {
  await s.connectors.deleteOfWorkspace(space.id, id);
  const agreements = new Agreements(space.db);
  for (const kind of [agreedServer, declinedServer]) agreements.forgetBelow(kind, subjectOf(id, ""));
}

/** A file changed so short a time ago could change again without another time, where times are kept in whole seconds. */
const settled = 2000;
/** What tells one state of the file from another without reading it. The time of the last change of any kind cannot be set by a program. */
function stampOf(folder: string): string | undefined {
  const found = lstatSync(join(folder, ".mcp.json"), { throwIfNoEntry: false, bigint: true });
  if (!found || Date.now() - Number(found.ctimeMs) < settled) return undefined;
  return [found.ino, found.size, found.mtimeNs, found.ctimeNs].join(" ");
}
/** Answers why a server that a workspace's file named must not be used now, or undefined. It is asked before every use, so the file is read again only when it is another. */
export function checkOfSources(s: Services): (userId: string, source: ConnectorSource) => string | undefined {
  const known = new Map<string, { stamp: string; entries: FileEntry[] }>();
  const entriesOf = (id: string, folder: string): FileEntry[] => {
    const stamp = stampOf(folder);
    const last = known.get(id);
    if (last && last.stamp === stamp) return last.entries;
    known.delete(id);
    let entries: FileEntry[] = [];
    try { entries = readEntries(readServerFile(folder) ?? "{}"); } catch (error) { if (!(error instanceof UserError)) throw error; }
    if (stamp) known.set(id, { stamp, entries });
    return entries;
  };
  return (userId, { id, key }) => {
    const space = s.spaces.get(userId);
    const name = `The MCP server ${cleanName(key)}`;
    if (!s.workspaceExists(space, id)) { known.delete(id); return `${name} belongs to a workspace that no longer exists.`; }
    if (!s.workspaceManager.trusted(space, id)) return `${name} belongs to a workspace that the user does not trust. It can be used again once they trust the workspace on its page.`;
    let mount: Mount;
    // An offered folder can be away, or not be offered to this person any more.
    try { mount = mountOf(s, space, id); } catch (error) { if (error instanceof UserError) return `${name} cannot be used now. ${error.message}`; throw error; }
    const entry = entriesOf(id, mount.host).find((each) => each.key === key);
    if (entry?.draft && new Agreements(space.db).agreed(agreedServer, subjectOf(id, key), entry.hash) && !problemOf(entry.draft, mount)) return undefined;
    return `${name} changed in this workspace. The user has to look at it on the workspace's page before it can be used again.`;
  };
}
