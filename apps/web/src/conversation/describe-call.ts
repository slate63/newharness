import { HelperTrace, type ToolCall } from "@newharness/protocol";

const telling = ["command", "path", "query", "handle", "question", "pattern", "title", "name", "task", "text"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** What a finished command left behind. The core sends these facts for the interface only, so nothing about them is certain. */
export type RunFacts = { exitCode: number | null; handle: string; outputPath: string; notAllowed: boolean; timedOut: boolean; /** It ran in the built-in shell. */ inShell: boolean; /** The other computer it ran on. */ on: string };
export function runFacts(detail: unknown): RunFacts {
  const facts = isRecord(detail) ? detail : {};
  const text = (name: string): string => (typeof facts[name] === "string" ? facts[name] : "");
  return { exitCode: typeof facts["exitCode"] === "number" ? facts["exitCode"] : null, handle: text("handle"), outputPath: text("outputPath"), notAllowed: facts["notAllowed"] === true, timedOut: facts["timedOut"] === true, inShell: facts["engine"] === "built-in", on: text("on") };
}

/** Which side-panel item a call made or changed. Nothing for one that was only read. */
export function panelFacts(detail: unknown): { itemId: string; version: number | null; /** What it was called then. */ title: string } | null {
  if (!isRecord(detail) || typeof detail["itemId"] !== "string" || detail["itemId"] === "" || detail["read"] === true) return null;
  return { itemId: detail["itemId"], version: typeof detail["version"] === "number" ? detail["version"] : null, title: typeof detail["title"] === "string" ? detail["title"] : "" };
}

/** Earlier chats that a step found or read. `eventId` is the message that was named first. */
export type PastChat = { id: string; title: string; eventId: string | null };
export function pastChats(detail: unknown): PastChat[] {
  const list = isRecord(detail) && Array.isArray(detail["chats"]) ? detail["chats"].filter(isRecord) : [];
  return list.flatMap(({ id, title, eventId }) => (typeof id === "string" && typeof title === "string" ? [{ id, title, eventId: typeof eventId === "string" ? eventId : null }] : []));
}

/** The files that a step made or a tool handed over with it. */
export function madeFiles(detail: unknown): string[] {
  const made = isRecord(detail) ? detail["made"] : null;
  return Array.isArray(made) ? made.filter((id) => typeof id === "string") : [];
}

/** What a tool of an MCP server gave beside its words and files. All of it is the server's claim, so a page is opened only by the address that is shown. */
export type GivenLink = { key: string; title: string; address: string; opens: boolean };
export function toolGave(detail: unknown): { links: GivenLink[]; forUser: string } {
  const facts = isRecord(detail) ? detail : {};
  const links = Array.isArray(facts["links"]) ? facts["links"].filter(isRecord) : [];
  return {
    links: links.flatMap(({ key, uri, title }) => (typeof key === "string" && typeof uri === "string" && typeof title === "string" ? [{ key, title, ...pageOf(uri) }] : [])),
    forUser: typeof facts["forUser"] === "string" ? facts["forUser"] : "",
  };
}
/** An address as the browser reads it, which shows foreign letters in a host for what they are. A name before an @ could pass for the host, so that one does not open. */
function pageOf(uri: string): { address: string; opens: boolean } {
  if (!/^https?:/i.test(uri) || !URL.canParse(uri)) return { address: uri, opens: false };
  const { href, username, password } = new URL(uri);
  return { address: href, opens: !username && !password };
}

/** What an edit or a new file did, for the interface to draw. */
export function changeFacts(detail: unknown): { path: string; diff: string; created: boolean } | null {
  if (!isRecord(detail) || typeof detail["diff"] !== "string" || typeof detail["path"] !== "string") return null;
  return { path: detail["path"], diff: detail["diff"], created: detail["created"] === true };
}

/** A file that a step deleted, or moved to another path. */
export function goneFacts(detail: unknown): { path: string; to: string | null } | null {
  if (!isRecord(detail) || typeof detail["path"] !== "string") return null;
  const short = (path: string): string => path.replace(/^\/workspace\//, "");
  if (typeof detail["movedTo"] === "string") return { path: short(detail["path"]), to: short(detail["movedTo"]) };
  return detail["removed"] === true ? { path: short(detail["path"]), to: null } : null;
}

/** What a subtask was asked, and how many steps it took. */
export function delegateFacts(detail: unknown): { task: string; turns: number | null } | null {
  if (!isRecord(detail) || typeof detail["task"] !== "string") return null;
  return { task: detail["task"], turns: typeof detail["turns"] === "number" ? detail["turns"] : null };
}

/** The tasks a `delegate` call hands on. Nothing for the short form with one task, or when they cannot be read. */
export type HandedOn = { id: string; helper: string; task: string; needs: string[]; files: string[]; check: string };
export function handedOn(call: ToolCall): HandedOn[] {
  let parsed: unknown;
  try { parsed = JSON.parse(call.arguments); } catch { return []; }
  const list = isRecord(parsed) && Array.isArray(parsed["tasks"]) ? parsed["tasks"].filter(isRecord) : [];
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : []);
  return list.map((task) => ({ id: text(task["id"]), helper: text(task["helper"]), task: text(task["task"]), needs: texts(task["needs"]), files: texts(task["files"]), check: text(task["check"]) }));
}

/** The same, with the short form as a list of one. It has no name of its own, so its id is what the core calls it. */
export function tasksOf(call: ToolCall): HandedOn[] {
  const list = handedOn(call);
  const task = argument(call, "task");
  return list.length > 0 || !task.trim() ? list : [{ id: loneTask, helper: "builder", task, needs: [], files: [], check: "" }];
}
export const loneTask = "task";

/** How each helper ended and what it reported. */
export type HelperReport = { id: string; state: string; text: string; turns: number; cut: boolean };
export function helperReports(detail: unknown): HelperReport[] {
  const list = isRecord(detail) && Array.isArray(detail["reports"]) ? detail["reports"].filter(isRecord) : [];
  return list.flatMap(({ id, state, text, turns, cut }) => (typeof id === "string" && typeof state === "string" && typeof text === "string" ? [{ id, state, text, turns: typeof turns === "number" ? turns : 0, cut: cut === true }] : []));
}

/** What else is kept of each helper: when it ran, one line of its report and its steps. Results from before this was kept have none of it. */
export function helperTraces(detail: unknown): HelperTrace[] {
  const list = isRecord(detail) && Array.isArray(detail["reports"]) ? detail["reports"] : [];
  return list.flatMap((entry) => { const read = HelperTrace.safeParse(entry); return read.success ? [read.data] : []; });
}
/** The detail of the short form, turned into that of a list. */
export function withLone(detail: unknown, text: string): unknown {
  return isRecord(detail) && typeof detail["task"] === "string" && typeof detail["state"] === "string" ? { reports: [{ ...detail, id: loneTask, text }] } : detail;
}

/** The MCP server that has to be signed in to before this call can work, if that is why it failed. */
export const signInNeeded = (detail: unknown): string | null => (isRecord(detail) && typeof detail["needsSignIn"] === "string" ? detail["needsSignIn"] : null);
/** Which connector and tool a `call_tool` went to. The core says so in the detail; the call itself names them together. */
export function connectorCall(call: ToolCall, detail: unknown): { connector: string; tool: string } {
  const facts = isRecord(detail) ? detail : {};
  if (typeof facts["connector"] === "string" && typeof facts["tool"] === "string") return { connector: facts["connector"], tool: facts["tool"] };
  const name = argument(call, "name");
  const match = /^(.+?)(?:__|\/|:)(.+)$/.exec(name);
  return { connector: match?.[1] ?? "", tool: match?.[2] ?? name };
}

/** One text argument of a call, or nothing when it is missing or the arguments cannot be read. */
export function argument(call: ToolCall, name: string): string {
  try {
    const parsed: unknown = JSON.parse(call.arguments);
    const value = isRecord(parsed) ? parsed[name] : "";
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** The one argument that says most about a call, and all of them written out for reading. */
export function describeCall(call: ToolCall): { subject: string; pretty: string; /** What `pretty` is written in, for its colours. */ language: "json" | "" } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    return { subject: "", pretty: call.arguments, language: "json" };
  }
  if (typeof parsed !== "object" || parsed === null) return { subject: "", pretty: call.arguments, language: "json" };
  const entries = Object.entries(parsed);
  const found = telling.map((name) => entries.find(([key, value]) => key === name && typeof value === "string")?.[1] as string | undefined).find(Boolean) ?? "";
  // A lone text argument reads better as itself than as JSON.
  const only = entries.length === 1 && typeof entries[0]?.[1] === "string" ? entries[0][1] : null;
  return { subject: found.split("\n")[0]?.slice(0, 200) ?? "", pretty: only ?? JSON.stringify(parsed, null, 2), language: only === null ? "json" : "" };
}
