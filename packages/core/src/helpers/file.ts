import type { PermissionMode, ReasoningEffort } from "@newharness/protocol";
import { isMap, isScalar, LineCounter, parseDocument, stringify } from "yaml";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { mapTools, quoteColons, splitHeader } from "../skills/format.ts";
import { chooseEffort } from "./choice.ts";
import { helperKinds, helperNames } from "./kinds.ts";

/** Who wrote the file. What comes from a workspace or a plugin was written by a stranger. */
export type HelperOrigin = "user" | "project" | "workspace" | "plugin" | "everyone";
export type HelperFile = {
  name: string; description: string; instructions: string;
  /** All it can call, in this app's names. */
  tools: string[]; writes: boolean;
  /** `inherit`, `main`, `utility` or `<connection>/<model>`. */
  model: string;
  /** Null takes that of the work. */
  effort: ReasoningEffort | null; steps: number; mode: PermissionMode | null; skills: string[];
  /** The only MCP servers it reaches. When there are none, `call_tool` among the tools says whether it reaches all of the person's. */
  servers: string[]; keepsNotes: boolean;
  /** Keys that change nothing here. */
  unused: string[]; warnings: string[];
};

export const mostBytes = 32 * 1024;
export const tooLarge = () => new UserError("invalid", "This file is too large for a helper: at most 32 KB.");
const manyTokens = 2000;
const mostTokens = 8000;
const mostSkills = 3;
const mostSteps = 200;
const usualSteps = 40;
const reaching = ["find", "call_tool"];
const noConnection = "This helper cannot choose a connection, because it did not come from you.";

const oneLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
/** Words of the file inside a sentence of ours. */
const short = (text: string): string => { const line = oneLine(text); return line.length > 100 ? `${line.slice(0, 100)}…` : line; };
const plain = (value: unknown): string => (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? oneLine(String(value)) : "");
const nothing = (value: unknown): boolean => value === undefined || value === null;

/** The keys and values at the top. Stricter than for a skill: a key given twice and an alias are refused, because they hide what counts. */
function readTop(header: string): [string, unknown][] {
  let lines = new LineCounter();
  const unreadable = (offset: number) => new UserError("invalid", `The top of the file could not be read: line ${lines.linePos(offset).line + 1}.`);
  // Looking for keys given twice is left to the loop below: the library compares each key with every other one.
  const read = (text: string) => parseDocument(text, { lineCounter: lines, logLevel: "error", uniqueKeys: false });
  let document = read(header);
  if (document.errors.length) { lines = new LineCounter(); document = read(quoteColons(header)); }
  const wrong = document.errors[0];
  if (wrong) throw unreadable(wrong.pos[0]);
  if (!isMap(document.contents)) throw new UserError("invalid", "The top of the file could not be read: it must hold lines such as name: release-notes.");
  let values: Record<string, unknown>;
  try {
    values = document.toJS({ maxAliasCount: 0 }) as Record<string, unknown>;
  } catch (error) {
    // The library's word for any alias, also one that names nothing.
    if (error instanceof ReferenceError) throw new UserError("invalid", "The top of the file uses an alias, a word that begins with *. Write the value itself.");
    throw new UserError("invalid", "The top of the file could not be read.");
  }
  const seen = new Set<string>();
  for (const { key } of document.contents.items) {
    // Other keys, such as lists, name no setting.
    if (!isScalar(key)) continue;
    const name = String(key.value);
    if (seen.has(name)) throw unreadable(key.range?.[0] ?? 0);
    seen.add(name);
  }
  return Object.entries(values);
}

/** One setting, by any of its spellings. Capitals, dashes and underscores make no difference, so that `Tools` is a limit like `tools`. */
const settings = new Map(Object.entries({
  name: "name", description: "description", tools: "tools", disallowedtools: "disallowedTools", model: "model", effort: "effort", reasoningeffort: "effort",
  maxturns: "steps", steps: "steps", permissionmode: "mode", skills: "skills", mcpservers: "servers", memory: "memory",
} as const));
type Setting = typeof settings extends Map<string, infer Name> ? Name : never;

/** The words of a list or of a line. Undefined when something in it is no word. */
function words(value: unknown, line: RegExp): string[] | undefined {
  if (nothing(value)) return [];
  const entries = typeof value === "string" ? (value.match(line) ?? []) : value;
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string")) return undefined;
  return [...new Set((entries as string[]).map(oneLine).filter(Boolean))];
}
/** `Bash(git add *) Read` holds spaces inside brackets. */
const toolWords = /[^\s,()]+(?:\([^()]*\))?/g;
const toolsIn = (value: unknown): string[] | undefined => words(value, toolWords)?.flatMap((entry) => entry.match(toolWords) ?? []);
const bare = (tool: string): string => tool.split("(")[0] as string;

const modes = new Map<string, PermissionMode>([["plan", "plan"], ["ask", "ask"], ["default", "ask"], ["acceptedits", "accept-edits"], ["autorun", "auto-run"]]);
const squeezed = (word: string): string => word.toLowerCase().replace(/[-_]/g, "");

/** Reads the file of a helper. Files written for other tools must load, so a word nobody knows is a warning. It never gives more than the file would without it. */
export function parseHelper(text: string, origin: HelperOrigin): HelperFile {
  if (Buffer.byteLength(text) > mostBytes) throw tooLarge();
  const parts = splitHeader(text);
  if (!parts) throw new UserError("invalid", "The file of a helper must begin with a header between two lines of ---.");
  const warnings: string[] = [];
  const unused: string[] = [];
  const given = new Map<Setting, { key: string; value: unknown }[]>();
  for (const [key, value] of readTop(parts.header)) {
    const setting = settings.get(squeezed(key));
    if (setting) given.set(setting, [...(given.get(setting) ?? []), { key, value }]); else unused.push(short(key));
  }
  for (const [setting, [first, ...others]] of given) {
    if (first && others.length && setting !== "disallowedTools") warnings.push(`${first.key} counts, and ${others.map(({ key }) => key).join(", ")} does not: both say the same thing.`.slice(0, 300));
  }
  const has = (setting: Setting) => given.has(setting);
  const value = (setting: Setting): unknown => given.get(setting)?.[0]?.value;
  const unknown = (what: string, setting: Setting, instead: string) => warnings.push(`${what} "${short(plain(value(setting)))}" is not known here. ${instead}`);

  const name = plain(value("name")).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!name) throw new UserError("invalid", "A helper needs a name with letters from a to z or digits.");
  if (name.length > 40) throw new UserError("invalid", "The name of this helper is too long: at most 40 characters.");
  if ((helperNames as readonly string[]).includes(name)) throw new UserError("invalid", `${name} is one of the app's own helpers. Choose another name.`);
  const description = plain(value("description"));
  if (!description) throw new UserError("invalid", "Say when it should be used. The assistant chooses by that.");
  const instructions = parts.body.trim();
  const tokens = estimateTokens(instructions);
  if (tokens > mostTokens) throw new UserError("invalid", `These instructions are too long: about ${tokens} tokens of at most 8,000. Move details into a skill.`);
  if (tokens >= manyTokens) warnings.push(`The instructions are long: about ${tokens} tokens. They take a large share of a small window.`);
  if (!instructions) warnings.push("The file holds no instructions below its header.");

  const servers = words(value("servers"), /[^,]+/g) ?? [];
  if (has("servers") && !servers.length) warnings.push("The file names no MCP server that could be read, so this helper reaches none.");

  const tools = readTools();
  function readTools(): string[] {
    const allowed = new Set<string>(helperKinds.builder.tools);
    if (has("tools")) {
      const asked = toolsIn(value("tools")) ?? [];
      const { mapped } = mapTools(asked.map(bare));
      for (const tool of allowed) if (!mapped.includes(tool)) allowed.delete(tool);
      const left = asked.filter((tool) => !mapTools([bare(tool)]).mapped.some((each) => allowed.has(each)));
      const limited = asked.filter((tool) => tool.includes("(") && !left.includes(tool));
      if (left.length) warnings.push(`Not given to a helper: ${short(left.join(", "))}.`);
      if (limited.length) warnings.push(`The limits in brackets do not count here; the whole tool is given: ${short(limited.join(", "))}.`);
      if (!allowed.size) warnings.push("The file names no tool that a helper can have, so this helper has none.");
    }
    if (servers.length) for (const tool of reaching) allowed.add(tool);
    else if (has("servers")) allowed.delete("call_tool");
    for (const { value: list } of given.get("disallowedTools") ?? []) {
      const taken = toolsIn(list);
      if (!taken || taken.includes("*")) {
        if (!taken) warnings.push("What this helper is not allowed could not be read, so it has no tools.");
        allowed.clear();
        continue;
      }
      const { mapped, missing } = mapTools(taken.map(bare));
      for (const tool of mapped) allowed.delete(tool);
      // One tool of an MCP server cannot be held back alone.
      if (missing.some((tool) => tool.toLowerCase().startsWith("mcp__"))) allowed.delete("call_tool");
      const strange = missing.filter((tool) => !tool.toLowerCase().startsWith("mcp__"));
      if (strange.length) warnings.push(`This app has no tool with these names to hold back: ${short(strange.join(", "))}.`);
    }
    return helperKinds.builder.tools.filter((tool) => allowed.has(tool));
  }

  let model = "inherit";
  if (!nothing(value("model"))) {
    const wanted = plain(value("model"));
    const word = wanted.toLowerCase();
    if (word === "inherit" || word === "main" || word === "utility") model = word;
    else if (origin === "workspace" || origin === "plugin") warnings.push(noConnection);
    else if (wanted) model = wanted;
    else warnings.push("The model could not be read. The helper takes that of the work.");
  }

  let effort: ReasoningEffort | null = null;
  if (!nothing(value("effort"))) {
    effort = chooseEffort(plain(value("effort"))) ?? null;
    if (!effort) unknown("The effort", "effort", "The helper takes that of the work.");
  }

  let steps = usualSteps;
  if (!nothing(value("steps"))) {
    const wanted = plain(value("steps"));
    const number = wanted ? Number(wanted) : Number.NaN;
    if (Number.isNaN(number)) unknown("The number of steps", "steps", `It is ${usualSteps}.`);
    else {
      steps = Math.min(mostSteps, Math.max(1, Math.floor(number)));
      if (steps !== number) warnings.push(`The most steps are a whole number from 1 to ${mostSteps}, so it is ${steps}.`);
    }
  }

  let mode: PermissionMode | null = null;
  if (has("mode")) {
    const known = modes.get(squeezed(plain(value("mode"))));
    mode = known ?? "ask";
    if (!known) unknown("The permission mode", "mode", "The helper asks first.");
  }

  const wantedSkills = words(value("skills"), /[^\s,]+/g);
  if (!wantedSkills) warnings.push("The skills could not be read, so none is loaded.");
  const skills = wantedSkills?.slice(0, mostSkills) ?? [];
  if (wantedSkills && wantedSkills.length > mostSkills) warnings.push(`A helper loads at most ${mostSkills} skills. Left out: ${short(wantedSkills.slice(mostSkills).join(", "))}.`);

  let keepsNotes = false;
  if (!nothing(value("memory"))) {
    // Other tools say here where the notes are kept.
    const word = plain(value("memory")).toLowerCase();
    keepsNotes = ["true", "user", "project", "local"].includes(word);
    if (!keepsNotes && word !== "false" && word !== "none") unknown("The setting memory", "memory", "The helper keeps no notes.");
  }

  return { name, description, instructions, tools, writes: tools.some((tool) => tool === "edit" || tool === "write" || tool === "run"), model, effort, steps, mode, skills, servers, keepsNotes, unused, warnings };
}

/** The file for somebody else, who may have another connection of the same name. A model that names one becomes `inherit`; all else stays as it was written. */
export function withoutConnection(text: string): { text: string; warnings: string[] } {
  const file = parseHelper(text, "user");
  if (["inherit", "main", "utility"].includes(file.model)) return { text, warnings: file.warnings };
  const warnings = [...file.warnings, noConnection];
  const parts = splitHeader(text);
  const document = parseDocument(parts?.header ?? "", { logLevel: "error", uniqueKeys: false });
  if (parts && !document.errors.length && isMap(document.contents)) {
    for (const item of document.contents.items) if (isScalar(item.key) && settings.get(squeezed(String(item.key.value))) === "model") item.value = document.createNode("inherit");
    const changed = `---\n${document.toString({ lineWidth: 0 }).trimEnd()}\n---\n${parts.body}`;
    if (parseHelper(changed, "user").model === "inherit") return { text: changed, warnings };
  }
  return { text: writeHelper({ ...file, model: "inherit" }), warnings };
}

/** The file of a helper, so that reading it gives the same. Keys that are not used here are left out. */
export function writeHelper(file: HelperFile): string {
  // Naming servers gives the tools that reach them, so one it does not have must be held back.
  const without = file.servers.length ? reaching.filter((tool) => !file.tools.includes(tool)) : [];
  const top = {
    name: file.name, description: file.description, tools: file.tools,
    ...(without.length ? { disallowedTools: without } : {}),
    model: file.model,
    ...(file.effort ? { effort: file.effort } : {}),
    maxTurns: file.steps,
    ...(file.mode ? { permissionMode: file.mode } : {}),
    ...(file.skills.length ? { skills: file.skills } : {}),
    ...(file.servers.length ? { mcpServers: file.servers } : {}),
    ...(file.keepsNotes ? { memory: true } : {}),
  };
  return `---\n${stringify(top, { lineWidth: 0, aliasDuplicateObjects: false })}---\n\n${file.instructions}\n`;
}
