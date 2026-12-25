/**
 * Reads hooks from a file, reads what a hook answers, makes what a hook from a file is told, and says whether a hook
 * is meant for a call. Nothing here runs anything, reads a file or opens a connection: it only turns text into shapes.
 * A file may come from a stranger, so nothing in it is run as a regular expression and its size has a limit.
 */

export type HookPoint = "start" | "message" | "before-tool" | "after-tool" | "end" | "question";
export type HookAction =
  | { kind: "note"; text: string }
  | { kind: "refuse"; reason: string }
  | { kind: "helper"; helper: string; task: string; rounds: number }
  | { kind: "command"; command: string }
  | { kind: "address"; url: string; content: boolean };
/** A hook as a person or a file writes it. The same fields as the shape of the protocol will have. */
export type HookDraft = {
  name: string; point: HookPoint;
  /** This app's names. None means all. */
  tools: string[];
  /** A glob on the path or on the full name of an MCP server's tool. For `run`, text to find in the command. Empty fits every call. */
  pattern: string;
  in: "agent" | "chat" | "both"; action: HookAction;
  /** Null takes the usual time of the point. */
  seconds: number | null; required: boolean;
};
/** The neutral shape is that of agent-plugins.org, the common one that of files written for large coding tools. */
export type HookShape = "neutral" | "common";
export type FileHook = HookDraft & {
  /** Fields of the file that change nothing here. */
  unused: string[];
  /** Why it cannot be used. Empty when it can. */
  problem: string;
  /** Files below the place that the command names itself. */
  files: string[];
  shape: HookShape;
  /** The file's word for the point. When the app has no such point, `point` is only a stand-in and `problem` says so. */
  event: string;
};
export type HookAnswer = {
  /** The call is not made, with this reason. */
  refuse?: string;
  /** Text for the model. At `end` the model goes on with it. */
  text?: string;
  /** It wanted to hold the person's message back, which is never done. */
  heldBack?: true;
  /** Why the run counts as failed, in a few words. */
  failed?: string;
};
/** What happened, for a hook from a file. */
export type HookFacts = {
  conversationId: string;
  /** At `message`. */
  prompt?: string;
  /** Around tools. `paths` are whole paths, as the workspace resolves them; `result` is there afterwards. */
  call?: { id: string; name: string; args: unknown; paths: string[]; result?: unknown };
  /** At `end`: a hook has sent the model on already. */
  goingOn?: boolean;
  /** At `question`: what the person is asked. */
  question?: string;
  /** For an address, from an incognito conversation or a helper of one: nothing of the content goes along. */
  withoutContent?: boolean;
};

export const cannotRun = "This app cannot run this kind of hook.";
export const noSuchPoint = "This app has no such point.";
const mostBytes = 256 * 1024;
const mostHooks = 200;
const mostTools = 20;
const mostAlternatives = 32;
const noReason = "no reason was given";

const points: Record<string, HookPoint> = { SessionStart: "start", UserPromptSubmit: "message", PreToolUse: "before-tool", PostToolUse: "after-tool", Stop: "end", Notification: "question" };
const events: Record<HookPoint, string> = { start: "SessionStart", message: "UserPromptSubmit", "before-tool": "PreToolUse", "after-tool": "PostToolUse", end: "Stop", question: "Notification" };
/** The names a matcher may hold: those of files written for other tools, and this app's own. */
const matcherNames: Record<string, string> = {
  Read: "read", Edit: "edit", Write: "write", Bash: "run", Grep: "search", Glob: "search", Task: "delegate",
  read: "read", edit: "edit", write: "write", run: "run", search: "search", delegate: "delegate", call_tool: "call_tool",
};
const actionsAt: Record<HookPoint, HookAction["kind"][]> = {
  start: ["note", "command", "address"], message: ["note", "command", "address"], "before-tool": ["refuse", "command", "address"],
  "after-tool": ["note", "command", "address"], end: ["note", "helper", "command", "address"], question: ["address"],
};
/** Whether a hook at this point can have this kind of action. */
export const mayDo = (point: HookPoint, kind: HookAction["kind"]): boolean => actionsAt[point].includes(kind);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const words = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
/** A folder that can stand in a command as it is, whatever quotes are around it. */
const plainFolder = /^[\w./-]+$/;
const plainWord = /^[\w./:=@%+,-]+$/;
const quoted = (word: string): string => (plainWord.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
const pluginFolder = /\$\{(?:CLAUDE_)?PLUGIN_ROOT\}|\$(?:CLAUDE_)?PLUGIN_ROOT\b/g;
const projectFolder = /\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g;
const pluginData = /\$\{?(?:CLAUDE_)?PLUGIN_DATA\b/;

/** Fits like `*` in a file name: a part that is `many` takes any number of items, every other part exactly one. The work grows only with items times parts. */
function fits<Item, Part>(items: readonly Item[], parts: readonly Part[], many: (part: Part) => boolean, one: (item: Item, part: Part) => boolean): boolean {
  let at = 0;
  let next = 0;
  let star = -1;
  let taken = 0;
  while (at < items.length) {
    if (next < parts.length && many(parts[next] as Part)) { star = next++; taken = at; }
    else if (next < parts.length && one(items[at] as Item, parts[next] as Part)) { at++; next++; }
    else if (star >= 0) { at = ++taken; next = star + 1; }
    else return false;
  }
  while (next < parts.length && many(parts[next] as Part)) next++;
  return next === parts.length;
}

/** One name against one name of a pattern, with `*` and `?`. A name that begins with a dot is a name like others. */
const fitsText = (text: string, pattern: string): boolean => fits([...text], [...pattern], (part) => part === "*", (character, part) => part === "?" || part === character);

/** `a{b,c}` as `ab` and `ac`. Braces within braces, braces without a comma and more than 32 results stay as they are written. */
function alternatives(pattern: string): string[] {
  let made = [""];
  let at = 0;
  while (at < pattern.length) {
    const open = pattern.indexOf("{", at);
    const close = open < 0 ? -1 : pattern.indexOf("}", open);
    if (close < 0) break;
    const inside = pattern.slice(open + 1, close);
    const choices = inside.includes(",") && !inside.includes("{") ? inside.split(",") : [`{${inside}}`];
    if (made.length * choices.length > mostAlternatives) return [pattern];
    const before = pattern.slice(at, open);
    made = made.flatMap((start) => choices.map((choice) => start + before + choice));
    at = close + 1;
  }
  const rest = pattern.slice(at);
  return made.map((start) => start + rest);
}

const namesOf = (path: string): string[] => path.split("/").filter((name) => name && name !== ".");

/**
 * Whether a glob meets a whole path. Capitals make no difference. A pattern that does not begin with `/` is looked for
 * below any folder, and one that meets a folder meets everything below it, so that a rule on `secrets` also holds for
 * `secrets/key`. `**` stands for any number of folders, also none.
 */
function fitsPath(path: string, pattern: string): boolean {
  const names = namesOf(path.toLowerCase());
  return alternatives(pattern.toLowerCase().replaceAll("\\", "/")).some((each) => {
    const parts = namesOf(each);
    if (!parts.length) return false;
    if (!each.startsWith("/")) parts.unshift("**");
    parts.push("**");
    return fits(names, parts, (part) => part === "**", fitsText);
  });
}

/**
 * Whether a hook is meant for a call. `paths` are whole paths as the workspace resolves them: for a file that `write`
 * moves, the old and the new one. `text` is the command of `run` and the full name of the tool for `call_tool`.
 */
export function matches(hook: Pick<HookDraft, "tools" | "pattern">, call: { name: string; paths: string[]; text?: string }): boolean {
  if (hook.tools.length && !hook.tools.includes(call.name)) return false;
  if (!hook.pattern) return true;
  const text = call.text?.toLowerCase();
  if (call.name === "run") return text !== undefined && text.includes(hook.pattern.toLowerCase());
  if (call.name === "call_tool") return text !== undefined && alternatives(hook.pattern.toLowerCase()).some((each) => fitsText(text, each));
  return call.paths.some((path) => fitsPath(path, hook.pattern));
}

type Matcher = { tools: string[]; pattern: string; unused: string[] };

/**
 * The tools a matcher names. It is empty, `*`, or names with `|` or `,` between them, each a word that may end in `.*`.
 * Anything else is undefined, and so is one that names nothing this app has. It is never run as a regular expression.
 */
function readMatcher(value: unknown): Matcher | undefined {
  if (value === undefined || value === null) return { tools: [], pattern: "", unused: [] };
  if (typeof value !== "string") return undefined;
  const whole = value.trim();
  if (whole === "" || whole === "*") return { tools: [], pattern: "", unused: [] };
  const all = whole.split(/[|,]/).map((word) => word.trim());
  if (all.length > mostTools) return undefined;
  const tools = new Set<string>();
  /** Full names of MCP servers' tools, as globs. */
  const reached: string[] = [];
  const unused: string[] = [];
  for (const word of all) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*(\.\*)?$/.test(word)) return undefined;
    const open = word.endsWith(".*");
    const stem = open ? word.slice(0, -2) : word;
    if (stem.startsWith("mcp__") || (open && "mcp__".startsWith(stem))) {
      const rest = stem.slice(5);
      const cut = rest.indexOf("__");
      const server = cut < 0 ? rest : rest.slice(0, cut);
      const tool = cut < 0 ? "" : rest.slice(cut + 2);
      if (cut < 0 && open) reached.push(`${server}*`);
      else if (cut > 0 && (tool || open)) reached.push(`${server}.${tool}${open ? "*" : ""}`);
      else unused.push(`matcher: ${word}`);
      continue;
    }
    const known = Object.keys(matcherNames).filter((name) => (open ? name.startsWith(stem) : name === stem));
    if (!known.length) unused.push(`matcher: ${word}`);
    for (const name of known) {
      const mapped = matcherNames[name] as string;
      if (mapped === "call_tool") reached.push("*"); else tools.add(mapped);
    }
  }
  if (!tools.size && !reached.length) return undefined;
  if (!reached.length) return { tools: [...tools], pattern: "", unused };
  if (reached.includes("*")) return { tools: [...tools, "call_tool"], pattern: "", unused };
  // One pattern cannot be a tool's name for one tool and a path for another.
  if (tools.size) return undefined;
  const pattern = reached.length === 1 ? (reached[0] as string) : `{${reached.join(",")}}`;
  return pattern.length > 300 ? undefined : { tools: ["call_tool"], pattern, unused };
}

type Read = Pick<FileHook, "tools" | "pattern" | "in" | "action" | "seconds" | "required" | "unused" | "files"> & { name: string };

/** One handler of a file. `entry` is what holds it in the common shape, with the matcher. A text is why it cannot be used. */
function readHandler(shape: HookShape, point: HookPoint, entry: Record<string, unknown> | undefined, handler: Record<string, unknown>, place: string): Read | string {
  const kind = handler.type === undefined ? "command" : handler.type;
  if (kind !== "command" && kind !== "http") return cannotRun;
  if ("if" in handler || (entry && "if" in entry)) return cannotRun;
  if (pluginData.test(JSON.stringify(handler))) return cannotRun;
  const matcher = readMatcher(entry ? entry.matcher : handler.matcher);
  if (!matcher) return cannotRun;
  const used = new Set(["type", "matcher", "timeout", "onFailure", "name", ...(kind === "command" ? ["command", "args"] : ["url"])]);
  const unused = [...matcher.unused, ...Object.keys(entry ?? {}).filter((key) => key !== "matcher" && key !== "hooks"), ...Object.keys(handler).filter((key) => !used.has(key))];
  let seconds: number | null = null;
  if (handler.timeout !== undefined) {
    if (typeof handler.timeout === "number" && handler.timeout > 0) seconds = Math.min(120, Math.ceil(handler.timeout));
    else unused.push("timeout");
  }
  const rest = { name: oneLine(words(handler.name)).slice(0, 60), tools: matcher.tools, pattern: matcher.pattern, seconds, required: handler.onFailure === "block", unused };
  if (!mayDo(point, kind === "command" ? "command" : "address")) return cannotRun;
  if (kind === "http") {
    const url = words(handler.url);
    if (!url || url.length > 2000 || !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return cannotRun;
    return { ...rest, in: "both", action: { kind: "address", url, content: true }, files: [] };
  }
  const first = words(handler.command);
  const args = handler.args === undefined ? [] : handler.args;
  if (!first.trim() || first.includes("\0") || !Array.isArray(args) || args.some((each) => typeof each !== "string" || each.includes("\0"))) return cannotRun;
  const usesPlace = (shape === "neutral" && first.startsWith("./")) || first.search(pluginFolder) >= 0;
  if (usesPlace && !plainFolder.test(place)) return cannotRun;
  const files = new Set<string>();
  let start: string;
  if (shape === "neutral" && first.startsWith("./")) {
    start = quoted(`${place}/${first.slice(2)}`);
    files.add(first.slice(2));
  } else {
    start = first.replace(pluginFolder, () => place).replace(projectFolder, () => "/workspace");
    if (usesPlace) for (const found of start.matchAll(new RegExp(`${place.replace(/[.\\/-]/g, "\\$&")}["']?/([\\w./-]+)`, "g"))) files.add(found[1] as string);
  }
  const command = [start, ...(args as string[]).map(quoted)].join(" ");
  if (command.length > 4000) return cannotRun;
  return { ...rest, in: "agent", action: { kind: "command", command }, files: [...files].filter((path) => !namesOf(path).includes("..")) };
}

/**
 * The hooks of a file such as `.agents/hooks.json` or the hooks file of a plugin. `place` is the folder the file's
 * own paths start from, as a command will see it: `.agents` for a workspace, the plugin's folder for a plugin. An entry
 * of an event that holds a list `hooks` is in the common shape, any other one in the neutral shape. A hook without a
 * name of its own is called after its point and its number there, in the order of the file. What cannot be used is
 * listed too, with the reason.
 */
export function readHooks(text: string, place: string): { hooks: FileHook[]; problem: string } {
  if (text.length > mostBytes) return { hooks: [], problem: "This file is too large for hooks: at most 256 KB." };
  let file: unknown;
  try { file = JSON.parse(text); } catch { return { hooks: [], problem: "This file of hooks could not be read: it is not JSON." }; }
  if (!isRecord(file) || !isRecord(file.hooks)) return { hooks: [], problem: "This file names no hooks." };
  const hooks: FileHook[] = [];
  const counted = new Map<string, number>();
  for (const [event, entries] of Object.entries(file.hooks)) {
    const point = Object.hasOwn(points, event) ? points[event] : undefined;
    /** The handlers of this event, each with what holds it. */
    const handlers: { shape: HookShape; entry?: Record<string, unknown>; handler: unknown }[] = [];
    for (const entry of Array.isArray(entries) ? entries : [entries]) {
      if (isRecord(entry) && Array.isArray(entry.hooks)) for (const handler of entry.hooks) handlers.push({ shape: "common", entry, handler });
      else handlers.push({ shape: "neutral", handler: entry });
    }
    for (const { shape, entry, handler } of handlers) {
      if (hooks.length >= mostHooks) return { hooks, problem: "This file holds too many hooks. Only the first 200 are listed." };
      const key = point ?? oneLine(event).slice(0, 40);
      const number = (counted.get(key) ?? 0) + 1;
      counted.set(key, number);
      const read = !point ? noSuchPoint : isRecord(handler) ? readHandler(shape, point, entry, handler, place) : cannotRun;
      const numbered = `${key} ${number}`;
      if (typeof read === "string") {
        const command = isRecord(handler) ? words(handler.command).slice(0, 4000) : "";
        hooks.push({ name: numbered, point: point ?? "start", tools: [], pattern: "", in: "agent", action: { kind: "command", command }, seconds: null, required: false, unused: [], problem: read, files: [], shape, event });
      } else hooks.push({ ...read, name: read.name || numbered, point: point as HookPoint, problem: "", shape, event });
    }
  }
  return { hooks, problem: "" };
}

/**
 * What a hook's answer means. `output` is the standard output of a command or the body of an address's answer, for
 * which a status from 200 to 299 is exit code 0. Nothing in an answer can allow a call, change its arguments or lift
 * a limit: `allow`, `ask`, changed input and every field not named here are passed over.
 */
export function readAnswer(shape: HookShape, point: HookPoint, exitCode: number, output: string, errors: string): HookAnswer {
  if (exitCode !== 0) {
    const said = errors.trim();
    // Only files written for other tools give 2 a meaning. Everywhere else it is a failure like any other code.
    if (shape === "common" && exitCode === 2 && point !== "start" && point !== "question") {
      if (point === "before-tool") return { refuse: said || noReason };
      if (point === "message") return { heldBack: true };
      return said ? { text: said } : {};
    }
    return { failed: oneLine(said.split("\n")[0] ?? "").slice(0, 200) || `exit code ${exitCode}` };
  }
  const whole = output.trim();
  if (!whole) return {};
  let value: unknown;
  try { value = JSON.parse(whole); } catch { value = undefined; }
  if (!isRecord(value)) {
    if (shape === "neutral") return { failed: "its answer could not be read" };
    return point === "start" || point === "message" ? { text: whole } : {};
  }
  const specific = isRecord(value.hookSpecificOutput) ? value.hookSpecificOutput : {};
  const context = [words(value.additional_context), words(specific.additionalContext)].filter(Boolean).join("\n");
  const decision = words(value.decision);
  const reason = words(value.reason);
  const stops = decision === "deny" || decision === "block";
  const told = (...texts: string[]): HookAnswer => { const text = texts.filter(Boolean).join("\n"); return text ? { text } : {}; };
  switch (point) {
    case "start": return told(context);
    case "message": return { ...told(context), ...(stops ? { heldBack: true as const } : {}) };
    case "before-tool":
      if (specific.permissionDecision === "deny") return { refuse: words(specific.permissionDecisionReason) || reason || noReason };
      return stops ? { refuse: reason || noReason } : {};
    case "after-tool": return told(context, stops ? reason : "");
    case "end": return told(decision === "continue" || decision === "block" ? reason : "", context);
    case "question": return {};
  }
}

/** A call under the name and with the arguments that files written for other tools expect. */
function commonCall(call: NonNullable<HookFacts["call"]>): { name: string; input: unknown } {
  const args = isRecord(call.args) ? call.args : {};
  const path = call.paths[0] ?? args.path;
  switch (call.name) {
    case "read": return { name: "Read", input: { file_path: path } };
    case "edit": return { name: "Edit", input: { file_path: path, old_string: args.old_text, new_string: args.new_text, replace_all: args.all === true } };
    case "write": return { name: "Write", input: { file_path: path, content: args.content, ...(args.delete === true ? { delete: true } : {}), ...(call.paths[1] ? { move_to: call.paths[1] } : {}) } };
    case "run": return { name: "Bash", input: { command: args.command } };
    case "search": return { name: args.mode === "names" ? "Glob" : "Grep", input: call.args };
    case "delegate": return { name: "Task", input: call.args };
    case "call_tool": {
      const full = words(args.name);
      const dot = full.indexOf(".");
      return { name: dot > 0 ? `mcp__${full.slice(0, dot)}__${full.slice(dot + 1)}` : `mcp__${full}`, input: args.arguments ?? {} };
    }
    default: return { name: call.name, input: call.args };
  }
}

/**
 * What a hook from a file is told: the standard input of a command, or what is sent to an address. In the neutral
 * shape a tool has its name and arguments of this app, in the common shape those of the matcher.
 */
export function inputFor(shape: HookShape, point: HookPoint, facts: HookFacts): unknown {
  const input: Record<string, unknown> = { hook_event_name: events[point], session_id: facts.conversationId, cwd: "/workspace" };
  const content = !facts.withoutContent;
  if (point === "message" && content) input.prompt = facts.prompt ?? "";
  if ((point === "before-tool" || point === "after-tool") && facts.call) {
    const tool = shape === "common" ? commonCall(facts.call) : { name: facts.call.name, input: facts.call.args };
    input.tool_use_id = facts.call.id;
    input.tool_name = tool.name;
    if (content) {
      input.tool_input = tool.input;
      if (point === "after-tool") input[shape === "neutral" ? "tool_result" : "tool_response"] = facts.call.result ?? null;
    }
  }
  if (point === "end") input[shape === "neutral" ? "continuation_active" : "stop_hook_active"] = facts.goingOn === true;
  if (point === "question") {
    if (content) input.message = facts.question ?? "";
    input.notification_type = "permission_prompt";
  }
  return input;
}
