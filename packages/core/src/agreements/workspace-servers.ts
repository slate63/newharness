import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorDraft, WorkspaceServer } from "@newharness/protocol";
import { expand, type FileEntry, fileLimits, looksSecret, namesWorkspace, packageRunner, readEntries, tooLarge, variables } from "../connectors/config.ts";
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

/** Without the defaults of variables whose names look secret. */
const withoutDefaults = (text: string) => text.replace(/\$\{([A-Za-z_][\w.]*):-([^}]+)\}/g, (whole, name: string) => (looksSecret(name) ? `\${${name}:-${fromFile}}` : whole));
/** What a header or variable may show of its value. Of one that looks secret it is only whether the file holds a part of it. */
function safeValue(name: string, value: string): string {
  if (!looksSecret(name)) return withoutDefaults(value);
  const own = value.replace(/\$\{[A-Za-z_]\w*(?::-([^}]*))?\}/g, (_whole, fallback?: string) => fallback ?? "").trim();
  return /^(?:bearer|basic|token)?$/i.test(own) ? value : fromFile;
}
/** The draft as it may leave the server: without the values in the file that look secret. The command itself and the package it fetches stay as they are, because a person has to see what would run. */
export function withoutSecrets(draft: ConnectorDraft): ConnectorDraft {
  const { transport } = draft;
  const safe = (pairs: Record<string, string>) => Object.fromEntries(Object.entries(pairs).map(([name, value]) => [name, safeValue(name, value)]));
  const wanted = draft.wanted.map((value) => (value.secret && value.initial ? { ...value, initial: "", required: false } : value));
  if (transport.type === "remote") return { ...draft, wanted, transport: { ...transport, url: withoutDefaults(transport.url), headers: safe(transport.headers) } };
  const run = packageRunner(transport.command, transport.args);
  const runs = (part: string) => run !== undefined && [run.name, run.program].some((name) => name !== "" && (part === name || part.endsWith(`=${name}`)));
  return { ...draft, wanted, transport: { ...transport, args: transport.args.map((part) => (runs(part) ? part : withoutDefaults(part))), environment: safe(transport.environment) } };
}

/** On one line, and with a sign for each character that nobody sees. */
const onOneLine = (text: string) => text.replace(/[^\x20-\x7e]/gu, (sign) => (!/[\n\t]/.test(sign) && readable(sign) === sign ? sign : `\\u{${(sign.codePointAt(0) as number).toString(16)}}`));
const word = (part: string) => (/^[\w@%+=:,./${}~-]+$/.test(part) ? part : JSON.stringify(part));
/** Everything a person agrees to when they add the server, one fact to a line, and never a value that looks secret. */
export function shownEntry(draft: ConnectorDraft): string {
  const { transport, wanted } = withoutSecrets(draft);
  const [kind, pairs, secret] = transport.type === "remote" ? ["Header", transport.headers, transport.secretHeaders] as const : ["Variable", transport.environment, transport.secretEnvironment] as const;
  const given = (name: string) => (wanted.find((value) => value.name === name)?.required ? youGive : fromFile);
  return [
    transport.type === "remote" ? `Remote ${transport.url}` : `Program ${[transport.command, ...transport.args].map(word).join(" ")}`,
    ...Object.entries(pairs).map(([name, value]) => `${kind} ${name}: ${looksSecret(name) && value !== fromFile ? youGive : value}`),
    ...secret.map((name) => `${kind} ${name}: ${given(name)}`),
    ...wanted.filter(({ name }) => !secret.includes(name)).map(({ name, required }) => `Value ${name}: ${required ? youGive : "you can change this"}`),
  ].map(onOneLine).join("\n");
}

const shells = new Set(["sh", "bash", "dash", "zsh"]);
/** Variables that make a program load other code than its own. */
const loaders = new Set(["NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "LD_PRELOAD", "LD_LIBRARY_PATH", "BASH_ENV", "ENV", "PATH", "PERL5LIB", "PERL5OPT", "RUBYLIB", "RUBYOPT"]);
const programOf = (command: string) => command.split("/").at(-1) ?? "";
/** An address is no path. One that climbs up is: a program that takes it for a file would get out of its folder with it. */
const isAddress = (text: string) => /^[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*$/i.test(text) && !/(?:^|\/)\.\.(?:\/|$)/.test(text);
const isScopedPackage = (text: string) => /^@[a-z0-9_][\w.-]*\/[a-z0-9_][\w.-]*(?:@[\w.^~*-]+)?$/i.test(text);
/** An argument, and what follows each `=` in it. */
function piecesOf(argument: string): string[] {
  const pieces = [argument];
  for (let rest = argument; !isAddress(rest) && rest.includes("=");) pieces.push(rest = rest.slice(rest.indexOf("=") + 1));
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
  const folder = Object.fromEntries(variables(parts.join("\n")).filter(({ name }) => namesWorkspace(name)).map(({ name }) => [name, workspace.inside]));
  const first = Object.fromEntries(draft.wanted.filter(({ initial }) => initial).map(({ name, initial }) => [name, initial]));
  // A default counts where it stands. Once saved, the first one of a name counts everywhere.
  for (const values of [folder, { ...first, ...folder }]) {
    const [command = "", ...args] = parts.map((part) => expand(part, values));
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

/** What the file of a workspace offers this person. Nothing is read before they trust the workspace, and nothing starts or is asked by listing it. */
export function workspaceServers(s: Services, space: UserSpace, id: string): { problem: string; servers: WorkspaceServer[] } {
  if (!s.workspaceManager.trusted(space, id)) return { problem: "", servers: [] };
  const mount = mountOf(s, space, id);
  let entries: FileEntry[];
  try { entries = readEntries(readServerFile(mount.host) ?? "{}"); } catch (error) {
    if (error instanceof UserError) return { problem: error.message, servers: [] };
    throw error;
  }
  const sandbox = s.sandbox();
  const agreements = new Agreements(space.db);
  return {
    problem: "",
    servers: entries.map(({ key, hash, draft, problem }) => {
      const blocked = !draft ? "" : draft.transport.type === "program" && !sandbox.available ? `Programs cannot run on this server: ${sandbox.reason}` : problemOf(draft, mount);
      const state = !draft ? "invalid" : blocked ? "blocked" : agreements.agreed(declinedServer, subjectOf(id, key), hash) ? "declined" : "new";
      return { key, hash, state, problem: problem || blocked, draft: draft && withoutSecrets(draft), consent: draft ? shownEntry(draft) : "", agreed: "", connectorId: null };
    }),
  };
}
