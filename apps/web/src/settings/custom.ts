import { type Connection, type ConnectionCustom, mostRequestsAtOnce } from "@newharness/protocol";
import { strings } from "../strings.ts";

const words = strings.connectionCustom;

/** The custom part of a connection as it is typed. */
export type CustomText = { apiPath: string; modelNames: string; contextSize: string; programAddress: string; requestsAtOnce: string; extraBody: string; headers: string; removeHeaders: boolean };
export type CustomProblems = { [K in keyof CustomText]?: string };
export type ReadCustom = { custom: ConnectionCustom; headers: Record<string, string>; problems: CustomProblems };

const usual: ConnectionCustom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
const windowSize = { min: 1024, max: 10_000_000 };

export function writeCustom({ apiPath, modelNames, contextSize, programAddress = "", requestsAtOnce = 1, extraBody }: ConnectionCustom = usual): CustomText {
  return {
    apiPath, modelNames: modelNames.join("\n"), contextSize: contextSize === null ? "" : String(contextSize), programAddress, requestsAtOnce: String(requestsAtOnce),
    extraBody: Object.keys(extraBody).length > 0 ? JSON.stringify(extraBody, null, 2) : "", headers: "", removeHeaders: false,
  };
}

const linesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

function readObject(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readHeaders(text: string): { headers: Record<string, string>; problem: string | null } {
  const found = new Map<string, [name: string, value: string]>();
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    const [, name = "", value = ""] = /^\s*([^:\s]+)\s*:\s*(.*?)\s*$/.exec(line) ?? [];
    // The line may hold a secret, so the message gives its number and not its text.
    if (!/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(name) || !/^[ -~\u00a0-\u00ff]{1,2000}$/.test(value)) return { headers: {}, problem: words.badHeader(index + 1) };
    if (found.has(name.toLowerCase())) return { headers: {}, problem: words.twiceHeader(name) };
    found.set(name.toLowerCase(), [name, value]);
  }
  return { headers: Object.fromEntries(found.values()), problem: null };
}

export function readCustom(text: CustomText): ReadCustom {
  const modelNames = [...new Set(linesOf(text.modelNames))];
  const size = text.contextSize.trim();
  const contextSize = size === "" ? null : Number(size);
  const requestsAtOnce = Number(text.requestsAtOnce.trim() || 1);
  // As the server keeps it, so that an address that was not touched does not count as changed.
  const programAddress = text.programAddress.trim();
  const program = (/^https?:\/\//i.test(programAddress) ? programAddress : `http://${programAddress}`).replace(/\/+$/, "").replace(/\/v1$/, "");
  const extraBody = readObject(text.extraBody);
  const { headers, problem } = readHeaders(text.headers);
  const problems: CustomProblems = {};
  if (modelNames.length > 100 || modelNames.some((name) => name.length > 300)) problems.modelNames = words.badModels;
  if (contextSize !== null && !(Number.isInteger(contextSize) && contextSize >= windowSize.min && contextSize <= windowSize.max)) problems.contextSize = strings.server.number(String(windowSize.min), String(windowSize.max));
  if (programAddress && !(URL.canParse(program) && new URL(program).host && !new URL(program).username)) problems.programAddress = words.badProgram;
  if (!(Number.isInteger(requestsAtOnce) && requestsAtOnce >= 1 && requestsAtOnce <= mostRequestsAtOnce)) problems.requestsAtOnce = strings.server.number("1", String(mostRequestsAtOnce));
  if (!extraBody) problems.extraBody = words.badBody;
  if (problem) problems.headers = problem;
  return { custom: { apiPath: text.apiPath.trim(), modelNames, contextSize, ...(programAddress ? { programAddress: program } : {}), ...(requestsAtOnce === 1 ? {} : { requestsAtOnce }), extraBody: extraBody ?? {} }, headers, problems };
}

/** What to send: nothing for what was left alone, so that a saved connection keeps it. */
export function customChange(text: CustomText, saved: ConnectionCustom | undefined): { custom?: ConnectionCustom; headers?: Record<string, string> } {
  const { custom, headers } = readCustom(text);
  const same = saved && JSON.stringify(custom) === JSON.stringify(readCustom(writeCustom(saved)).custom);
  return { ...(!same && { custom }), ...(Object.keys(headers).length > 0 ? { headers } : text.removeHeaders && { headers: {} }) };
}

export const hasCustom = (connection: Connection | null): boolean =>
  connection !== null && (connection.headerNames.length > 0 || JSON.stringify(readCustom(writeCustom(connection.custom)).custom) !== JSON.stringify(usual));
