import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { ConnectorDraft, ConnectorTransport } from "@newharness/protocol";
import { strFromU8, unzipSync } from "fflate";
import { UserError } from "../errors.ts";

type Wanted = ConnectorDraft["wanted"][number];
const looksSecret = (name: string) => /key|token|secret|pass|auth|credential|cookie|bearer/i.test(name);
const want = (name: string, over: Partial<Wanted> = {}): Wanted => ({ name, title: name, help: "", secret: looksSecret(name), required: true, initial: "", ...over });
const cleanName = (name: string) => name.replace(/[^A-Za-z0-9 _.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 60) || "MCP server";

/** Finds `${NAME}` and `${NAME:-default}`, which stand for values the user gives here. */
function variables(text: string): Wanted[] {
  return [...text.matchAll(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g)].map((match) => want(match[1] as string, { required: match[2] === undefined, initial: match[2] ?? "" }));
}
export function expand(text: string, values: Record<string, string>): string {
  return text.replace(/\$\{([A-Za-z_][\w.]*)(?::-([^}]*))?\}/g, (_whole, name: string, fallback?: string) => values[name] ?? fallback ?? "");
}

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

/** Reads the common `mcpServers` shape, as other tools write it. */
export function readConfig(text: string): ConnectorDraft[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")); } catch { throw new UserError("invalid", "That is not valid JSON."); }
  const root = parsed as { mcpServers?: Record<string, Entry>; servers?: Record<string, Entry> };
  const servers = root.mcpServers ?? root.servers ?? (Object.values(parsed as object).every((entry) => entry && typeof entry === "object" && ("command" in entry || "url" in entry)) ? (parsed as Record<string, Entry>) : undefined);
  if (!servers || typeof servers !== "object" || !Object.keys(servers).length) throw new UserError("invalid", 'There are no MCP servers in that file. It should have an "mcpServers" section.');
  return Object.entries(servers).map(([name, entry]) => {
    const address = entry.url ?? entry.serverUrl;
    if (typeof address === "string") {
      const headers = lift(record(entry.headers));
      const transport: ConnectorTransport = { type: "remote", url: address, headers: headers.plain, secretHeaders: headers.secret, clientId: "" };
      return { name: cleanName(name), transport, wanted: [...variables(address), ...headers.wanted], bundleId: null, description: "", warnings: [] };
    }
    if (typeof entry.command !== "string") throw new UserError("invalid", `The MCP server "${name}" has neither a command nor a url.`);
    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const environment = lift(record(entry.env));
    const transport: ConnectorTransport = { type: "program", command: entry.command, args, environment: environment.plain, secretEnvironment: environment.secret };
    const wanted = [...variables([entry.command, ...args].join("\n")), ...environment.wanted];
    return { name: cleanName(name), transport, wanted: wanted.filter((value, index) => wanted.findIndex((other) => other.name === value.name) === index), bundleId: null, description: "", warnings: [] };
  });
}

type Manifest = {
  name?: string; display_name?: string; description?: string; version?: string;
  server?: { type?: string; entry_point?: string; mcp_config?: { command?: string; args?: string[]; env?: Record<string, string>; platform_overrides?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> } };
  user_config?: Record<string, { type?: string; title?: string; description?: string; required?: boolean; default?: unknown; sensitive?: boolean }>;
  compatibility?: { platforms?: string[] };
};
/** Unpacks an `.mcpb` bundle into `folder` and turns its manifest into a draft. */
export function readBundle(bytes: Uint8Array, folder: string, bundleId: string): ConnectorDraft {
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
  return {
    name: cleanName(manifest.display_name ?? manifest.name ?? "MCP server"), description: manifest.description ?? "", bundleId,
    warnings: [...(platforms && !platforms.includes("linux") ? [`This bundle says it is for ${platforms.join(", ")}, and NewHarness runs on Linux. It may not start.`] : []), ...(manifest.server?.type === "binary" ? ["This bundle runs a ready-made program, whose source you cannot read here."] : [])],
    transport: { type: "program", command: adapt(config.command), args: (config.args ?? []).map(adapt), environment: Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, adapt(value)])), secretEnvironment: [] },
    wanted: Object.entries(manifest.user_config ?? {}).map(([name, field]) => want(name, { title: field.title ?? name, help: field.description ?? "", secret: field.sensitive === true, required: field.required === true, initial: field.default === undefined ? "" : adapt(Array.isArray(field.default) ? field.default.join(",") : String(field.default)) })),
  };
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
