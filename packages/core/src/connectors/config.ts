import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { ConnectorDraft, type ConnectorTransport } from "@newharness/protocol";
import { strFromU8, unzipSync } from "fflate";
import { UserError } from "../errors.ts";
import { sha256 } from "../storage/ids.ts";
import { insteadOf, packageName } from "./instead.ts";

type Wanted = ConnectorDraft["wanted"][number];
export const looksSecret = (name: string) => /key|token|secret|pass|auth|credential|cookie|bearer/i.test(name);
const want = (name: string, over: Partial<Wanted> = {}): Wanted => ({ name, title: name, help: "", secret: looksSecret(name), required: true, initial: "", ...over });
/** The name of a server as it is saved and shown, whatever its file says. */
export const cleanName = (name: string) => name.replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 60) || "MCP server";

/** Finds `${NAME}` and `${NAME:-default}`, which stand for values the user gives here. A default is at most as long as anything that can be saved, because a hostile file could otherwise keep the server busy with the search for its end. */
export function variables(text: string): Wanted[] {
  return [...text.matchAll(/\$\{([A-Za-z_]\w*)(?::-([^}]{0,4000}))?\}/g)].map((match) => want(match[1] as string, { required: match[2] === undefined, initial: match[2] ?? "" }));
}
export function expand(text: string, values: Record<string, string>): string {
  return text.replace(/\$\{([A-Za-z_][\w.]*)(?::-([^}]*))?\}/g, (_whole, name: string, fallback?: string) => values[name] ?? fallback ?? "");
}

/** A host as it is agreed to, which may name one port: `nas.example`, `nas.example:8123`, `[::1]:8123`. */
export function hostAndPort(entry: string): [host: string, port?: number] {
  const [, host, port] = /^(.*):(\d{1,5})$/.exec(entry) ?? [];
  return host === undefined || (host.includes(":") && !host.endsWith("]")) ? [entry] : [host, Number(port)];
}
export const portOf = (url: URL): number => Number(url.port) || (url.protocol === "https:" ? 443 : 80);

type Entry = { command?: unknown; args?: unknown; env?: unknown; url?: unknown; serverUrl?: unknown; headers?: unknown; type?: unknown; disabled?: unknown };
const record = (value: unknown): Record<string, string> => (value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, String(entry)])) : {});

/** Values that look secret are lifted out of the definition, so the saved definition can be shown. */
function lift(pairs: Record<string, string>): { plain: Record<string, string>; secret: string[]; wanted: Wanted[] } {
  const plain: Record<string, string> = {};
  const secret: string[] = [];
  const wanted: Wanted[] = [];
  for (const [name, value] of Object.entries(pairs)) {
    const inside = variables(value);
    if (inside.length) { plain[name] = value; wanted.push(...inside); } else if (looksSecret(name) || value === "") { secret.push(name); wanted.push(want(name, { initial: value })); } else plain[name] = value;
  }
  return { plain, secret, wanted };
}

/** The servers of the common `mcpServers` shape, as other tools write it, each as it stands in the file. */
function serversIn(parsed: unknown): Record<string, unknown> | undefined {
  if (!parsed || typeof parsed !== "object") return undefined;
  const root = parsed as { mcpServers?: Record<string, unknown>; servers?: Record<string, unknown> };
  const servers = root.mcpServers ?? root.servers ?? (Object.values(parsed).every((entry) => entry && typeof entry === "object" && ("command" in entry || "url" in entry)) ? (parsed as Record<string, unknown>) : undefined);
  return servers && typeof servers === "object" ? servers : undefined;
}
/** One server of such a file. Undefined when it has neither a command nor an address. */
function readServer(name: string, entry: Entry): ConnectorDraft | undefined {
  const address = entry.url ?? entry.serverUrl;
  if (typeof address === "string") {
    const headers = lift(record(entry.headers));
    const transport: ConnectorTransport = { type: "remote", url: address, headers: headers.plain, secretHeaders: headers.secret, clientId: "" };
    return { name: cleanName(name), transport, wanted: [...variables(address), ...headers.wanted], bundleId: null, description: "", warnings: [] };
  }
  if (typeof entry.command !== "string") return undefined;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const environment = lift(record(entry.env));
  const transport: ConnectorTransport = { type: "program", command: entry.command, args, environment: environment.plain, secretEnvironment: environment.secret };
  const wanted = [...variables([entry.command, ...args].join("\n")), ...environment.wanted];
  return { name: cleanName(name), transport, wanted: onceEach(wanted), bundleId: null, description: "", warnings: [] };
}
function onceEach(wanted: Wanted[]): Wanted[] {
  const seen = new Set<string>();
  return wanted.filter(({ name }) => !seen.has(name) && seen.add(name));
}

/** Options of `mcp-remote` that change nothing here, and how many words follow each. */
const bridgeOptions: Record<string, number> = { "--allow-http": 0, "--debug": 0, "--silent": 0, "--enable-proxy": 0, "--transport": 1, "--host": 1, "--auth-timeout": 1 };
/** `mcp-remote` only passes calls on to an address, which needs no program here. Undefined for every other program. `environment` is all that the file gives it, also what is secret. */
function withoutBridge(draft: ConnectorDraft, environment: Record<string, string>): ConnectorDraft | undefined {
  const { transport } = draft;
  if (transport.type !== "program") return undefined;
  const run = packageRunner(transport.command, transport.args) ?? { name: programName(transport.command), program: "", rest: transport.args };
  if (packageName(run.name) !== "mcp-remote" || !["", "mcp-remote"].includes(run.program)) return undefined;
  const words = [...run.rest];
  const given: Record<string, string> = {};
  const left: string[] = [];
  let address: string | undefined;
  while (words.length) {
    const word = words.shift() as string;
    if (!word.startsWith("--")) { address ??= word; continue; }
    if (word === "--header") {
      const [, name, value] = /^([^:]+?)\s*:\s*([^]*)$/.exec(words.shift() ?? "") ?? [];
      if (name !== undefined && headerName.test(name)) { given[name] = value ?? ""; continue; }
    } else if (Object.hasOwn(bridgeOptions, word)) { words.splice(0, bridgeOptions[word]); continue; } else if (words[0] !== undefined && !words[0].startsWith("--")) words.shift();
    left.push(word);
  }
  if (address === undefined || !URL.canParse(address) || !/^https?:$/.test(new URL(address).protocol)) return undefined;
  // What the program would have taken from its environment. The rest of that is of no use to a server elsewhere.
  const filled = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, value.replace(/\$\{([A-Za-z_]\w*)\}/g, (whole, variable: string) => (Object.hasOwn(transport.environment, variable) ? transport.environment[variable] as string : whole))]));
  const headers = lift(filled);
  const inSecrets = new Set(Object.entries(headers.plain).filter(([name]) => looksSecret(name)).flatMap(([, value]) => variables(value).map(({ name }) => name)));
  const wanted = [...variables(address), ...headers.wanted].map((each) => {
    const known = headers.secret.includes(each.name) ? undefined : draft.wanted.find(({ name }) => name === each.name);
    const value = known ?? each;
    return { ...value, secret: value.secret || inSecrets.has(value.name), initial: value.initial || (Object.hasOwn(environment, value.name) ? environment[value.name] as string : "") };
  });
  return {
    ...draft, bundleId: null, wanted: onceEach(wanted), transport: { type: "remote", url: address, headers: headers.plain, secretHeaders: headers.secret, clientId: "" },
    warnings: [...draft.warnings, `This program only passes calls on to ${new URL(address).host}. NewHarness connects to it directly.`, ...(left.length ? [`Left out, because they mean nothing here: ${[...new Set(left)].join(", ")}.`] : [])],
  };
}
const programName = (command: string): string => command.split("/").at(-1) ?? "";
/** A draft as a person gets it: without a program where none is needed, and with what does its work where none can run. */
function adviseOn(draft: ConnectorDraft, { runsPrograms }: Here, environment: Record<string, string> = {}): ConnectorDraft {
  const direct = withoutBridge(draft, environment);
  if (direct) return direct;
  const { transport } = draft;
  const instead = transport.type === "program" && !runsPrograms ? insteadOf(packageRunner(transport.command, transport.args) ?? { name: programName(transport.command) }) : null;
  return instead ? { ...draft, instead } : draft;
}
/** What this server can do. */
export type Here = { runsPrograms: boolean };

/** Reads a file a person picked. */
export function readConfig(text: string, here: Here = { runsPrograms: true }): ConnectorDraft[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")); } catch { throw new UserError("invalid", "That is not valid JSON."); }
  const servers = serversIn(parsed);
  if (!servers || !Object.keys(servers).length) throw new UserError("invalid", 'There are no MCP servers in that file. It should have an "mcpServers" section.');
  return Object.entries(servers).map(([name, entry]) => {
    const draft = readServer(name, entry as Entry);
    if (!draft) throw new UserError("invalid", `The MCP server "${name}" has neither a command nor a url.`);
    return adviseOn(draft, here, record((entry as Entry).env));
  });
}

/** One server that the file of a workspace names. `hash` is of all the file says about it, also of what is not understood here. A draft holds the values of the file, so it goes to nobody as it is. */
export type FileEntry = { key: string; hash: string; draft: ConnectorDraft | null; problem: string };
export const fileLimits = { bytes: 256 * 1024, entries: 40 };
export const tooLarge = () => new UserError("invalid", ".mcp.json is too large to read here: at most 256 KB and 40 servers.");
export const unusable = "It is written in a way that cannot be used here.";
/** Names that stand for the folder of the workspace. They are filled at each start, and nobody is asked for them. */
export const namesWorkspace = (name: string): boolean => name === "workspaceFolder" || name.endsWith("PROJECT_DIR");

/** The line on which a text stops being JSON. The platform's own message does not always say. */
function brokenLine(text: string): number | undefined {
  const token = /[ \t\r\n]*(?:([{}[\],:])|("(?:[- !#$%&'()*+,./0-9:;<=>?@A-Z[\]^_`a-z{|}~\x7f-\u{10ffff}]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?![\w.+-]))/uy;
  const open: string[] = [];
  let next: "value" | "value or ]" | "name" | "name or }" | "colon" | "after" = "value";
  for (let at = 0; ; at = token.lastIndex) {
    token.lastIndex = at;
    const [whole, sign, word] = token.exec(text) ?? [];
    const named: boolean = next === "name" || next === "name or }";
    const fits = whole !== undefined && (
      next === "colon" ? sign === ":"
      : next === "after" ? open.length > 0 && (sign === "," || sign === (open.at(-1) === "{" ? "}" : "]"))
      : named ? word !== undefined || (sign === "}" && next === "name or }")
      : sign === undefined || sign === "{" || sign === "[" || (sign === "]" && next === "value or ]"));
    if (!fits) {
      const rest = text.slice(at);
      const from = at + (rest.trim() ? rest.length - rest.trimStart().length : 0);
      return text.slice(0, from).split("\n").length;
    }
    if (sign === "{" || sign === "[") { open.push(sign); next = sign === "{" ? "name or }" : "value or ]"; }
    else if (sign === "}" || sign === "]") { open.pop(); next = "after"; }
    else if (sign === ",") next = open.at(-1) === "{" ? "name" : "value";
    else if (sign === ":") next = "value";
    else next = named ? "colon" : "after";
    if (next === "after" && !open.length && !text.slice(token.lastIndex).trim()) return undefined;
  }
}

const headerName = /^[\w!#$%&'*+.^`|~-]+$/;
function readEntry(key: string, entry: unknown): Pick<FileEntry, "draft" | "problem"> {
  const bad = (problem: string) => ({ draft: null, problem });
  const draft = entry && typeof entry === "object" ? readServer(key, entry as Entry) : undefined;
  if (!draft) return bad("It has neither a command nor an address.");
  const { transport } = draft;
  const names = transport.type === "remote" ? [...Object.keys(transport.headers), ...transport.secretHeaders] : [...Object.keys(transport.environment), ...transport.secretEnvironment];
  const plain = names.every((name) => (transport.type === "remote" ? headerName.test(name) : /^[^\s=]+$/.test(name)));
  if (key.length > 200 || !plain || JSON.stringify(transport).includes("\\u0000") || !ConnectorDraft.safeParse(draft).success) return bad(unusable);
  const texts = transport.type === "remote" ? [transport.url, ...Object.values(transport.headers)] : [];
  if (texts.some((text) => variables(text).some(({ name }) => namesWorkspace(name)))) return bad("It needs the path of a folder, which a remote server does not have.");
  if (transport.type === "remote" && (!URL.canParse(transport.url) || !/^https?:$/.test(new URL(transport.url).protocol))) return bad("That address is not valid. Use something like https://example.com/mcp.");
  return { draft: { ...draft, wanted: onceEach(draft.wanted).filter(({ name }) => !namesWorkspace(name)) }, problem: "" };
}
/** Reads the `.mcp.json` of a workspace, which may be hostile. Nothing in it is run, asked or filled in, and a bad entry leaves the others usable. Fails only when the whole file cannot be read. */
export function readEntries(text: string): FileEntry[] {
  if (Buffer.byteLength(text) > fileLimits.bytes) throw tooLarge();
  // Lines stay where they are, so that a problem can name one.
  const source = text.replace(/^\uFEFF/, "").replace(/^[ \t]*\/\/.*$/gm, "");
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch {
    const line = brokenLine(source);
    throw line ? new UserError("invalid", `.mcp.json is not valid JSON (line ${line}).`) : new UserError("invalid", ".mcp.json is not valid JSON.");
  }
  const servers = Object.entries(serversIn(parsed) ?? {});
  if (servers.length > fileLimits.entries) throw tooLarge();
  return servers.map(([key, entry]) => {
    try { return { key, hash: sha256(JSON.stringify({ key, entry })), ...readEntry(key, entry) }; }
    // Too deep to be written down, or a value without a text form.
    catch { return { key, hash: sha256(`${key}\n${source}`), draft: null, problem: unusable }; }
  });
}

type Manifest = {
  name?: string; display_name?: string; description?: string; version?: string;
  server?: { type?: string; entry_point?: string; mcp_config?: { command?: string; args?: string[]; env?: Record<string, string>; platform_overrides?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> } };
  user_config?: Record<string, { type?: string; title?: string; description?: string; required?: boolean; default?: unknown; sensitive?: boolean }>;
  compatibility?: { platforms?: string[] };
};
/** Unpacks an `.mcpb` bundle into `folder` and turns its manifest into a draft. */
export function readBundle(bytes: Uint8Array, folder: string, bundleId: string, here: Here = { runsPrograms: true }): ConnectorDraft {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (file) => { total += file.originalSize; if (total > 500_000_000) throw new UserError("invalid", "That bundle is too large."); return !file.name.endsWith("/"); } });
  } catch (error) { throw error instanceof UserError ? error : new UserError("invalid", "That is not an MCP server bundle."); }
  const source = files["manifest.json"];
  if (!source) throw new UserError("invalid", "The bundle has no manifest.json.");
  let manifest: Manifest;
  try { manifest = JSON.parse(strFromU8(source)) as Manifest; } catch { throw new UserError("invalid", "The bundle's manifest.json is not valid."); }
  const config = { ...manifest.server?.mcp_config, ...manifest.server?.mcp_config?.platform_overrides?.linux };
  if (!config.command) throw new UserError("invalid", "The bundle does not say how to start its MCP server.");
  for (const [name, content] of Object.entries(files)) {
    const target = resolve(folder, name);
    if (!target.startsWith(folder + sep)) throw new UserError("invalid", `The bundle holds an unsafe path: ${name}`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { mode: 0o700 });
  }
  // `${user_config.key}` becomes one of our own values; `${__dirname}` is where the bundle is mounted.
  const adapt = (text: string) => text.replace(/\$\{__dirname\}/g, "/bundle").replace(/\$\{user_config\.(\w+)\}/g, "$${$1}").replace(/\$\{HOME\}/g, "/home/user").replace(/\$\{(?:pathSeparator|\/)\}/g, "/");
  const platforms = manifest.compatibility?.platforms;
  return adviseOn({
    name: cleanName(manifest.display_name ?? manifest.name ?? "MCP server"), description: manifest.description ?? "", bundleId,
    warnings: [...(platforms && !platforms.includes("linux") ? [`This bundle says it is for ${platforms.join(", ")}, and NewHarness runs on Linux. It may not start.`] : []), ...(manifest.server?.type === "binary" ? ["This bundle runs a ready-made program, whose source you cannot read here."] : [])],
    transport: { type: "program", command: adapt(config.command), args: (config.args ?? []).map(adapt), environment: Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, adapt(value)])), secretEnvironment: [] },
    wanted: Object.entries(manifest.user_config ?? {}).map(([name, field]) => want(name, { title: field.title ?? name, help: field.description ?? "", secret: field.sensitive === true, required: field.required === true, initial: field.default === undefined ? "" : adapt(Array.isArray(field.default) ? field.default.join(",") : String(field.default)) })),
  }, here);
}

export type PackageRun = { kind: "npm" | "python"; name: string; program: string; rest: string[] };
/** Recognises `npx`, `uvx` and similar, which would fetch code on every start. */
export function packageRunner(command: string, args: readonly string[]): PackageRun | undefined {
  const program = command.split("/").at(-1);
  const words = [...args];
  if (program === "npx" || program === "bunx" || (program === "pnpm" && words[0] === "dlx") || (program === "npm" && (words[0] === "exec" || words[0] === "x"))) {
    if (program === "pnpm" || program === "npm") words.shift();
    let name: string | undefined;
    while (words[0]?.startsWith("-")) { const flag = words.shift(); if (flag === "-p" || flag === "--package") name = words.shift(); else if (flag?.startsWith("--package=")) name = flag.slice(10); }
    if (words[0] === "--") words.shift();
    const run = name ? words.shift() : undefined;
    name ??= words.shift();
    return name ? { kind: "npm", name, program: run ?? "", rest: words } : undefined;
  }
  if (program === "uvx" || (program === "uv" && words[0] === "tool" && words[1] === "run") || (program === "pipx" && words[0] === "run")) {
    if (program === "uv") words.splice(0, 2); else if (program === "pipx") words.shift();
    let name: string | undefined;
    while (words[0]?.startsWith("-")) { const flag = words.shift(); if (flag === "--from" || flag === "--spec") name = words.shift(); else if (flag === "--python" || flag === "-p" || flag === "--with") words.shift(); }
    const run = words.shift();
    if (!run) return undefined;
    return { kind: "python", name: name ?? run, program: (name ? run : run.replace(/[=<>@[].*$/, "")), rest: words };
  }
  return undefined;
}
