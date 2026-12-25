/**
 * Reads what a plugin brings. The folder was unpacked from a stranger's archive, so nothing in it is run or followed: it is only turned into a list
 * with the whole text of each part. A part that cannot be read is listed with the reason, and the others stay usable.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { ConnectorDraft, PluginPart, PluginPartType } from "@newharness/protocol";
import { shownEntry } from "../agreements/workspace-servers.ts";
import { type FileEntry, readEntries } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { parseHelper } from "../helpers/file.ts";
import { holdsHidden, mostInPlace } from "../helpers/own.ts";
import { readHooks } from "../hooks/format.ts";
import { type Covered, definitionOf, filesBelow, hashOfHook, mostForPoint } from "../hooks/store.ts";
import { loadTimeCommands, type ParsedSkill, parseSkill, splitHeader } from "../skills/format.ts";
import { sha256 } from "../storage/ids.ts";

/** One part with what is needed to use it. `files` are those it consists of, from the folder of the plugin. */
export type PartRead = {
  id: string; type: PluginPartType; name: string; about: string; /** Why it cannot be used, or "". */ problem: string; hash: string; actsAlone: boolean;
  files: string[]; /** Its text, where that is more than its files. */ text?: string;
  /** What it is called in its file: of a hook its point and number, of an MCP server its name there. */ key: string;
  /** Of an MCP server. It holds the values of the file, so it goes to nobody as it is. */ draft?: ConnectorDraft;
};
export type PluginContent = {
  folder: string; /** Of all files with their paths. */ hash: string;
  name: string; title: string; description: string; pluginVersion: string; author: string; licence: string;
  parts: PartRead[]; warnings: string[]; /** The file that lists its hooks. */ hooksFile: string | null;
};

export const noPlugin = "There is no plugin in this archive.";
export const leadsOut = "This archive holds a path that leads outside, so it was not opened.";
const usualPlaces = "This app reads only the usual places.";
const noPlaceForIt = "This app has no place for it.";
const largestShown = 1024 * 1024;
/** What stands for the folder of the plugin. */
const ownFolder = /\$\{(?:CLAUDE_)?PLUGIN_ROOT(?::-[^}]*)?\}/g;
export const pluginRoots: readonly string[] = ["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT"];
/** Where commands and programs see the files of a plugin. */
export const placeOf = (name: string): string => `/plugins/${name}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const oneLine = (value: unknown, most = 300): string => { const text = typeof value === "string" || typeof value === "number" ? String(value).replace(/[\s\p{C}]+/gu, " ").trim() : ""; return text.length > most ? `${text.slice(0, most)}…` : text; };
/** Small letters, digits and single dashes. */
const nameFrom = (text: string, most: number): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, most).replace(/^-+|-+$/g, "");
const reasonOf = (error: unknown): string => `This part could not be read: ${oneLine(error instanceof Error ? error.message : String(error))}`;

/** All files, as paths from the folder. A link or anything else that is no plain file refuses the whole plugin. */
function filesOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return [];
    if (!entry.isFile()) throw new UserError("refused", leadsOut);
    return [relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/")];
  }).sort();
}

type Manifest = { file: string; isNeutral: boolean; values: Record<string, unknown> };
function findManifest(folder: string, files: ReadonlySet<string>, warnings: string[]): Manifest | undefined {
  for (const file of ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
    if (!files.has(file)) continue;
    let values: unknown;
    try { values = JSON.parse(readFileSync(join(folder, file), "utf8").replace(/^\uFEFF/, "")); } catch { values = undefined; }
    const isRoot = file === "plugin.json";
    if (!isRecord(values)) { if (!isRoot) warnings.push(`${file} could not be read, so what it says does not count.`); continue; }
    const isNeutral = isRoot && /^https:\/\/agent-plugins\.org\//.test(String(values.$schema ?? ""));
    // At the root any other tool may keep a file of that name.
    if (!isRoot || isNeutral) return { file, isNeutral, values };
  }
  return undefined;
}

/** A skill of a plugin, or a file of `commands/`, which only the person can start. `name` is what it is called with the plugin's name. */
export function parsePluginSkill(text: string, { name, folderName, isCommand, plugin }: { name?: string; folderName: string; isCommand: boolean; plugin: string }): ParsedSkill {
  const own = parseSkill(isCommand && !splitHeader(text) ? `---\nname: ${folderName}\n---\n\n${text}` : text, folderName);
  const called = nameFrom(isCommand ? folderName : own.header.name, 64) || nameFrom(folderName, 64);
  if (!called) throw new Error("its name has no letters from a to z and no digits");
  return {
    ...own, instructions: own.instructions.replace(ownFolder, placeOf(plugin)),
    header: { ...own.header, name: name ?? `${plugin}:${called}`, ...(isCommand ? { modelMayActivate: false, userMayActivate: true } : {}) },
  };
}
/** The name a file below `commands/` gives its command. */
export const commandName = (file: string): string => file.replace(/^commands\//, "").replace(/\.md$/, "").replaceAll("/", "-");

/** An MCP server as this app runs it: a path that begins with `./` starts from the folder of the plugin. */
function draftOf({ draft }: FileEntry): { draft: ConnectorDraft; usesFolder: boolean } {
  const { transport, wanted, ...rest } = draft as ConnectorDraft;
  const inFolder = (part: string) => (part.startsWith("./") ? `\${PLUGIN_ROOT}/${part.slice(2)}` : part);
  const its = transport.type === "program" ? { ...transport, command: inFolder(transport.command), args: transport.args.map(inFolder) } : transport;
  return { usesFolder: JSON.stringify(its).search(ownFolder) >= 0, draft: { ...rest, transport: its, wanted: wanted.filter(({ name }) => !pluginRoots.includes(name)) } };
}

/** The files that an agreement to a hook of the plugin covers, if its command can use some. */
export function coveredBy(folder: string, hooksFile: string | null): Covered[] {
  const defining = new Set(["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "hooks.json", "hooks/hooks.json", "mcp.json", ".mcp.json", ...(hooksFile ? [hooksFile] : [])]);
  return filesBelow(folder, "", (path) => /\.md$/i.test(path) || defining.has(path));
}
export const reachesFolder = (name: string) => { const place = placeOf(name); return (command: string): boolean => command.includes(place) || /^\s*["']?\.\//.test(command); };

/** Reads a plugin from its folder. `fallbackName` is for one that has no name of its own. */
export function readPlugin(folder: string, fallbackName: string): PluginContent {
  const all = filesOf(folder);
  const files = new Set(all);
  const warnings: string[] = [];
  const manifest = findManifest(folder, files, warnings);
  const values = manifest?.values ?? {};
  const name = nameFrom(oneLine(values.name) || fallbackName, 40);
  const hash = sha256(all.map((file) => `${file}\0${sha256(readFileSync(join(folder, file)))}`).join("\n"));
  const textOf = (file: string): string => readFileSync(join(folder, file), "utf8");
  const hashOf = (paths: readonly string[]): string => sha256(paths.map((file) => `${file}\0${sha256(readFileSync(join(folder, file)))}`).join("\n"));
  const hooksFile = manifest?.isNeutral ? "hooks.json" : "hooks/hooks.json", serversFile = manifest?.isNeutral ? "mcp.json" : ".mcp.json";
  const parts: PartRead[] = [];
  const taken = new Set<string>();
  /** Of two with one name the second cannot be used. */
  const add = (part: PartRead, unique = part.name) => {
    const twice = !part.problem && taken.has(unique);
    if (!part.problem) taken.add(unique);
    parts.push({ ...part, about: oneLine(part.about), ...(twice ? { problem: "Another part of this plugin has this name." } : {}) });
  };

  for (const file of all.filter((path) => /^skills\/[^/]+\/SKILL\.md$/.test(path))) {
    const folderName = file.split("/")[1] as string, own = all.filter((path) => path.startsWith(`skills/${folderName}/`)).sort((a, b) => Number(b === file) - Number(a === file));
    const part = { id: `skill:${folderName}`, type: "skill" as const, key: folderName, files: own, hash: hashOf(own) };
    try {
      const { header, instructions } = parsePluginSkill(textOf(file), { folderName, isCommand: false, plugin: name });
      add({ ...part, name: header.name, about: header.description, problem: "", actsAlone: loadTimeCommands(instructions).length > 0 });
    } catch (error) { add({ ...part, name: `${name}:${oneLine(folderName, 80)}`, about: "", problem: reasonOf(error), actsAlone: false }); }
  }
  for (const file of all.filter((path) => /^commands\/.+\.md$/.test(path))) {
    const key = commandName(file), part = { id: `command:${key}`, type: "command" as const, key: file, files: [file], hash: hashOf([file]) };
    try {
      const { header, instructions } = parsePluginSkill(textOf(file), { folderName: key, isCommand: true, plugin: name });
      add({ ...part, name: header.name, about: header.description, problem: "", actsAlone: loadTimeCommands(instructions).length > 0 });
    } catch (error) { add({ ...part, name: `${name}:${oneLine(key, 80)}`, about: "", problem: reasonOf(error), actsAlone: false }); }
  }
  for (const [index, file] of all.filter((path) => /^agents\/[^/]+\.md$/.test(path)).entries()) {
    const key = basename(file, ".md"), part = { id: `helper:${key}`, type: "helper" as const, key, files: [file], hash: hashOf([file]), actsAlone: false };
    try {
      if (index >= mostInPlace) throw new UserError("invalid", `Only the first ${mostInPlace} helpers of a plugin are read.`);
      const helper = parseHelper(textOf(file), "plugin");
      add({ ...part, name: `${name}:${helper.name}`, about: helper.description, problem: "" }, `helper ${helper.name}`);
    } catch (error) { add({ ...part, name: `${name}:${oneLine(key, 80)}`, about: "", problem: reasonOf(error) }); }
  }
  if (files.has(hooksFile)) {
    const { hooks, problem } = readHooks(textOf(hooksFile), placeOf(name));
    if (problem) parts.push({ id: "hook:file", type: "hook", key: "file", name: hooksFile, about: "", problem: reasonOf(new Error(problem)), hash: hashOf([hooksFile]), actsAlone: true, files: [hooksFile] });
    const reaches = reachesFolder(name), counted = new Map<string, number>();
    let shared: { covered: Covered[]; problem: string } | undefined;
    const covered = () => { if (!shared) try { shared = { covered: coveredBy(folder, hooksFile), problem: "" }; } catch (error) { if (!(error instanceof UserError)) throw error; shared = { covered: [], problem: error.message }; } return shared; };
    for (const hook of hooks) {
      const number = hook.problem ? 0 : (counted.get(hook.point) ?? 0) + 1;
      if (number) counted.set(hook.point, number);
      const its = !hook.problem && hook.action.kind === "command" && reaches(hook.action.command) ? covered() : { covered: [], problem: "" };
      const does = hook.action.kind === "command" ? hook.action.command : hook.action.kind === "address" ? hook.action.url : "";
      const named = its.covered.map(({ path, bytes }) => `\n\n== ${path} ==\n${shownFile(bytes)}`).join("");
      parts.push({
        id: `hook:${hook.key}`, type: "hook", key: hook.key, name: hook.name, about: oneLine(`${hook.event}: ${does}`), hash: hashOfHook(hook, its.covered), actsAlone: true, files: [], text: `${definitionOf(hook)}${named}`,
        problem: hook.problem || (number > mostForPoint ? `Only the first ${mostForPoint} hooks for a point are used.` : its.problem),
      });
    }
  }
  if (files.has(serversFile)) {
    let entries: FileEntry[] = [];
    try { entries = readEntries(textOf(serversFile)); } catch (error) {
      parts.push({ id: "mcp-server:!file", type: "mcp-server", key: "!file", name: serversFile, about: "", problem: reasonOf(error), hash: hashOf([serversFile]), actsAlone: true, files: [serversFile] });
    }
    for (const entry of entries) {
      const part = { id: `mcp-server:${entry.key.slice(0, 250)}`, type: "mcp-server" as const, key: entry.key, name: oneLine(entry.key, 80), actsAlone: true, files: [] };
      if (!entry.draft) { parts.push({ ...part, about: "", problem: reasonOf(new Error(entry.problem)), hash: entry.hash, text: "" }); continue; }
      const { draft, usesFolder } = draftOf(entry);
      const text = shownEntry(draft);
      const problem = usesFolder && draft.transport.type === "remote" ? "It needs the path of a folder, which a remote server does not have." : "";
      // An update can change the program behind an entry that stays the same.
      parts.push({ ...part, about: text.split("\n")[0] ?? "", problem, hash: sha256(JSON.stringify({ key: entry.key, entry: entry.hash, version: usesFolder ? hash : null })), text, draft });
    }
  }

  const other = (path: string, why: string, own: string[] = []) => parts.push({ id: `other:${path}`.slice(0, 300), type: "other", key: path, name: oneLine(path, 120), about: "", problem: why, hash: own.length ? hashOf(own) : sha256(JSON.stringify(values[path] ?? null)), actsAlone: false, files: own, ...(own.length ? {} : { text: JSON.stringify(values[path] ?? null, null, 2) }) });
  for (const file of manifest?.isNeutral ? ["hooks/hooks.json", ".mcp.json"] : ["hooks.json", "mcp.json"]) if (files.has(file)) other(file, usualPlaces, [file]);
  const usual: Record<string, string> = { skills: "skills", commands: "commands", agents: "agents", hooks: hooksFile, mcpServers: serversFile };
  for (const [key, place] of Object.entries(usual)) {
    const named = values[key];
    if (named === undefined || named === null) continue;
    const isUsual = (Array.isArray(named) ? named : [named]).every((each) => typeof each === "string" && each.replace(/^\.\//, "").replace(/\/+$/, "") === place);
    if (!isUsual) other(key, usualPlaces);
  }
  for (const key of ["lspServers", "outputStyles", "themes", "monitors", "channels", "apps"]) if (values[key] !== undefined) other(key, noPlaceForIt);
  for (const file of all) if (/^(?:themes|output-styles|monitors|rules|workflows)\//.test(file) || [".lsp.json", ".app.json", "settings.json"].includes(file)) other(file, noPlaceForIt, [file]);

  if (!manifest && !parts.some(({ type }) => type !== "other")) throw new UserError("invalid", noPlugin);
  if (!name) throw new UserError("invalid", "This plugin has no name with letters from a to z or digits.");
  if (name === "helper") throw new UserError("conflict", "The name helper is taken by the app. Choose another one.");
  const hidden = parts.filter(({ type, files: own }) => type !== "other" && own.some((file) => /\.(?:md|json)$/i.test(file) && holdsHidden(textOf(file)))).map((part) => part.name);
  if (hidden.length) warnings.push(`These parts hold characters that cannot be seen: ${hidden.slice(0, 5).join(", ")}${hidden.length > 5 ? ` and ${hidden.length - 5} more` : ""}. Look at them closely.`);
  // What acts by itself comes first, and what is not used last.
  const rank = ({ type, actsAlone }: PartRead) => (type === "other" ? 2 : actsAlone ? 0 : 1);
  return {
    folder, hash, name, warnings, hooksFile: files.has(hooksFile) ? hooksFile : null, parts: parts.toSorted((a, b) => rank(a) - rank(b)),
    title: oneLine(values.displayName ?? values.title, 80) || name, description: oneLine(values.description, 1000), pluginVersion: oneLine(values.version, 60),
    author: oneLine(isRecord(values.author) ? values.author.name : values.author, 120), licence: oneLine(values.license ?? values.licence, 80),
  };
}

/** A text as it is, and of anything else its size and its hash. */
function shownFile(bytes: Uint8Array): string {
  if (bytes.length <= largestShown) try { const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); if (!text.includes("\0")) return text; } catch { /* No text. */ }
  return `(${bytes.length.toLocaleString("en-US")} bytes that are not shown, SHA-256 ${sha256(bytes)})`;
}
/** The whole text of a part. */
export function textOfPart({ folder }: PluginContent, { files, text }: PartRead): string {
  if (text !== undefined) return text;
  const [first, ...others] = files.map((file) => ({ file, shown: shownFile(readFileSync(join(folder, file))) }));
  return [first?.shown ?? "", ...others.map(({ file, shown }) => `== ${file} ==\n${shown}`)].join("\n\n");
}

/** The parts of a new version against those of the one before, with the ones that are gone at the end. */
export function compareParts(before: PluginContent | undefined, after: PluginContent): { part: PartRead; change: PluginPart["change"] }[] {
  const old = new Map(before?.parts.map((part) => [part.id, part]));
  const now = after.parts.map((part) => { const its = old.get(part.id); old.delete(part.id); return { part, change: !its ? "new" as const : its.hash === part.hash ? "same" as const : "changed" as const }; });
  return [...now, ...[...old.values()].map((part) => ({ part, change: "removed" as const }))];
}
