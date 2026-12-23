import type { OwnHelper } from "@newharness/protocol";

/** What the form can change in the file of a helper. The server alone reads the file; here it is only written. */
export type HelperFields = Pick<OwnHelper, "name" | "description" | "tools" | "model" | "effort" | "steps" | "keepsNotes"> & { instructions: string };

export const usualSteps = 40;
/** Naming MCP servers gives a helper these, so one that it is not to have must be held back. */
const reaching = ["find", "call_tool"];

type Parts = { start: string; header: string; between: string; body: string };
/** Cuts a file where the server does. Undefined for a text without a header. */
function split(text: string): Parts | undefined {
  const match = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/.exec(text);
  return match ? { start: match[1] as string, header: match[2] as string, between: match[3] as string, body: match[4] as string } : undefined;
}
export const instructionsIn = (text: string): string => (split(text)?.body ?? "").trim().replaceAll("\r\n", "\n");

/** The spellings of a setting, without capitals, dashes and underscores. */
const spellings = {
  name: ["name"], description: ["description"], tools: ["tools"], disallowedTools: ["disallowedtools"], model: ["model"], effort: ["effort", "reasoningeffort"], maxTurns: ["maxturns", "steps"], memory: ["memory"],
} as const;
type Setting = keyof typeof spellings;

/** The key a line of the header begins with. A line that goes on with the value of the key above has none. */
function keyOf(line: string): string | undefined {
  const match = /^(?:"([^"]+)"|'([^']+)'|([^\s#"'[\]{}-][^:]*?))\s*:(?=\s|$)/.exec(line);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

/** Puts a value in the place of the one that is there, or at the end. Null takes the setting out. All other lines stay as they are. */
function put(lines: string[], setting: Setting, value: string | null): string[] {
  const known: readonly string[] = spellings[setting];
  const next: string[] = [];
  let left = value;
  let dropping = false;
  for (const line of lines) {
    const key = keyOf(line);
    if (key !== undefined) {
      dropping = known.includes(key.toLowerCase().replace(/[-_]/g, ""));
      if (dropping && left !== null) { next.push(`${key}: ${left}`); left = null; }
    }
    // A comment at the edge belongs to what follows.
    if (!dropping || line.startsWith("#")) next.push(line);
  }
  return left === null ? next : [...next, `${setting}: ${left}`];
}

/** A text in quotes is the same in YAML as in JSON. */
const quoted = (value: string): string => JSON.stringify(value);
/** A name with a dash is never a number or a word such as `null`, so it needs no quotes. */
const word = (value: string): string => (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(value) ? value : quoted(value));
const listed = (values: readonly string[]): string => `[${values.join(", ")}]`;

/**
 * The file with what was changed in the form. `before` is what the form showed for `text`, null for a new helper.
 * Only settings that differ are written, so comments and keys that this app does not use stay.
 */
export function withFields(text: string, before: HelperFields | null, after: HelperFields, servers: readonly string[]): string {
  const parts = split(text) ?? { start: "---\n", header: "", between: "\n---\n", body: "" };
  const end = parts.start.endsWith("\r\n") ? "\r\n" : "\n";
  const old = before ?? { name: null, description: null, tools: null, model: "inherit", effort: null, steps: usualSteps, keepsNotes: false, instructions: "" };
  let { header } = parts;
  const set = (setting: Setting, value: string | null): void => { header = put(header === "" ? [] : header.split(/\r?\n/), setting, value).join(end); };
  if (after.name !== old.name) set("name", word(after.name));
  if (after.description !== old.description) set("description", quoted(after.description));
  if (old.tools === null || listed(after.tools) !== listed(old.tools)) {
    const without = servers.length ? reaching.filter((tool) => !after.tools.includes(tool)) : [];
    set("tools", listed(after.tools));
    set("disallowedTools", without.length ? listed(without) : null);
  }
  if (after.model !== old.model) set("model", after.model === "inherit" ? null : quoted(after.model));
  if (after.effort !== old.effort) set("effort", after.effort && quoted(after.effort));
  if (after.steps !== old.steps) set("maxTurns", String(after.steps));
  if (after.keepsNotes !== old.keepsNotes) set("memory", after.keepsNotes ? "true" : null);
  const body = after.instructions === old.instructions ? parts.body : `${end}${after.instructions.replaceAll("\n", end)}${end}`;
  return `${parts.start}${header}${parts.between}${body}`;
}
