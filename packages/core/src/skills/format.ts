import { parse } from "yaml";

export type SkillHeader = {
  name: string; description: string; license: string; compatibility: string; metadata: Record<string, string>;
  /** As written, for the skill's page. */
  allowedTools: string[];
  whenToUse: string; argumentHint: string; pathTriggers: string[];
  modelMayActivate: boolean; userMayActivate: boolean; separateContext: boolean;
  /** Which helper does a skill that runs apart, and with what, as written. They count for such a skill only. */
  agent: string; model: string; effort: string;
  /** Fields this app reads but does not act on. */
  unsupported: string[];
};
export type ParsedSkill = { header: SkillHeader; instructions: string; warnings: string[] };

const list = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  // `Bash(git add *) Read` holds spaces inside brackets.
  return typeof value === "string" ? (value.match(/[^\s,(]+(?:\([^)]*\))?/g) ?? []) : [];
};
const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).trim() : "");
const flag = (value: unknown, fallback: boolean): boolean => (value === undefined || value === null ? fallback : value === true || value === "true");

/** The YAML between two lines of --- at the top of a file, and the text below it. */
export function splitHeader(source: string): { header: string; body: string } | undefined {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(source);
  return match ? { header: match[1] as string, body: match[2] as string } : undefined;
}
/** Repairs a very common slip: an unquoted colon inside the description. */
export const quoteColons = (header: string): string =>
  header.replace(/^([\w-]+): (?!["'|>[{])(.*:.*)$/gm, (_line, key: string, value: string) => `${key}: ${JSON.stringify(value)}`);

/** Reads a `SKILL.md`. Skills written for other tools must load, so only a missing name or description is fatal. */
export function parseSkill(source: string, folderName: string): ParsedSkill {
  const parts = splitHeader(source);
  if (!parts) throw new Error("SKILL.md must begin with a header between two lines of ---.");
  let fields: Record<string, unknown>;
  try {
    fields = (parse(parts.header) ?? {}) as Record<string, unknown>;
  } catch {
    try { fields = (parse(quoteColons(parts.header)) ?? {}) as Record<string, unknown>; } catch (error) { throw new Error(`The header of SKILL.md is not valid YAML: ${(error as Error).message.split("\n")[0]}`); }
  }
  const field = (...names: string[]) => names.map((name) => fields[name]).find((value) => value !== undefined);
  const name = text(field("name")) || folderName;
  const description = text(field("description")) || parts.body.trim().split(/\n\s*\n/)[0]?.replace(/^#+\s*/, "").slice(0, 1024) || "";
  if (!description) throw new Error("SKILL.md needs a description that says what the skill does and when to use it.");
  const warnings: string[] = [];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) warnings.push(`The name "${name}" does not follow the specification: up to 64 lowercase letters, digits and single dashes.`);
  if (name !== folderName) warnings.push(`The name "${name}" differs from its folder "${folderName}".`);
  if (description.length > 1024) warnings.push("The description is longer than the specification's 1,024 characters.");
  const metadata = field("metadata");
  const separateContext = text(field("context")) === "fork";
  return {
    instructions: parts.body.trim(), warnings,
    header: {
      name, description, license: text(field("license")), compatibility: text(field("compatibility")),
      metadata: metadata && typeof metadata === "object" ? Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : String(value)])) : {},
      allowedTools: list(field("allowed-tools", "allowed_tools", "tools")), whenToUse: text(field("when_to_use", "when-to-use")), argumentHint: text(field("argument-hint", "argument_hint")),
      pathTriggers: list(field("paths", "globs")), modelMayActivate: !flag(field("disable-model-invocation"), false), userMayActivate: flag(field("user-invocable"), true),
      separateContext, agent: text(field("agent")), model: text(field("model")), effort: text(field("effort")),
      unsupported: (separateContext ? ["hooks"] : ["model", "hooks", "effort"]).filter((key) => fields[key] !== undefined),
    },
  };
}

const toolNames: Record<string, string> = {
  read: "read", view: "read", edit: "edit", multiedit: "edit", write: "write", create: "write", bash: "run", shell: "run", execute: "run", terminal: "run", run: "run",
  glob: "search", grep: "search", search: "search", ls: "search", todowrite: "todo", todo: "todo", task: "delegate", agent: "delegate", delegate: "delegate", askuserquestion: "ask_user", ask_user: "ask_user", skill: "activate_skill", panel: "panel",
  websearch: "find", webfetch: "read", find: "find", call_tool: "call_tool", activate_skill: "activate_skill", note: "note",
};
/** Maps another tool's names to this app's. A name with no equivalent is reported, and simply is not available. */
export function mapTools(names: readonly string[]): { mapped: string[]; missing: string[] } {
  const mapped = new Set<string>();
  const missing: string[] = [];
  for (const name of names) {
    const known = name.replace(/\(.*$/, "").toLowerCase();
    // A file may name `constructor`, which every object has.
    const found = Object.hasOwn(toolNames, known) ? toolNames[known] : undefined;
    if (found) mapped.add(found); else missing.push(name);
  }
  return { mapped: [...mapped], missing };
}

const loadLine = /!`([^`\n]+)`/g;
/** Shell lines some tools run while loading a skill. Here they need consent that quotes them. */
export const loadTimeCommands = (instructions: string): string[] => [...instructions.matchAll(loadLine)].map((match) => match[1] as string);

export function fillInstructions(instructions: string, input: { folder: string; args: string; outputs?: ReadonlyMap<string, string> }): string {
  const words = input.args.match(/"[^"]*"|'[^']*'|\S+/g)?.map((word) => word.replace(/^(["'])(.*)\1$/, "$2")) ?? [];
  let used = false;
  const filled = instructions
    .replace(loadLine, (_whole, command: string) => input.outputs?.get(command) ?? `[not run: ${command}]`)
    .replace(/\$\{(?:CLAUDE_)?SKILL_DIR\}|\{baseDir\}/g, input.folder)
    .replace(/\$ARGUMENTS\[(\d+)\]|\$(\d)(?!\d)/g, (_whole, index?: string, short?: string) => { used = true; return words[Number(index ?? short)] ?? ""; })
    .replace(/\$ARGUMENTS\b/g, () => { used = true; return input.args; });
  return !used && input.args ? `${filled}\n\nArguments: ${input.args}` : filled;
}
