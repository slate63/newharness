import type { ConversationEvent, ModelRef } from "@newharness/protocol";
import { type ChatMessage, type ContentPart, historyArguments, type ToolCall } from "@newharness/runtime";
import { sha256 } from "../storage/ids.ts";
import type { EventOf, PrefixBody } from "./store.ts";

export type Rendered = { prefix: EventOf<"prefix">; body: PrefixBody; messages: ChatMessage[] };

const collapsedLine = (event: EventOf<"tool">) => `[Earlier ${event.body.name} result, collapsed: ${event.body.summary}]`;

/** `vision`: whether the model can be shown pictures. Undefined for a beginning from before that was noted. */
export type ContentOf = (event: EventOf<"user">, vision: boolean | undefined) => string | ContentPart[];

export const sameModel = (a: ModelRef, b: ModelRef): boolean => a.connectionId === b.connectionId && a.model === b.model;
/** Some chat templates refuse the ids that other models give their calls. All take nine letters and digits. */
const plainId = (id: string): string => sha256(id).slice(0, 9);

/**
 * Turns a branch into the messages the model is sent. Pure and append-only: adding an event never changes
 * how the ones before it are rendered, which is what keeps the backend's prompt cache valid.
 */
export function render(path: readonly ConversationEvent[], prefixOf: (eventId: string) => PrefixBody, contentOf: ContentOf): Rendered | undefined {
  const prefix = path.findLast((event) => event.kind === "prefix");
  if (!prefix || prefix.kind !== "prefix") return undefined;
  const body = prefixOf(prefix.id);
  const start = path.findIndex((event) => event.id === (body.since ?? prefix.id));
  const messages: ChatMessage[] = [{ role: "system", content: body.system }];
  const collapsed = new Set(path.slice(start).flatMap((event) => (event.kind === "trim" ? event.body.collapsed : [])));

  /** Consecutive user messages are joined, because some chat templates insist on turns. */
  const addUser = (content: string | ContentPart[]) => {
    const last = messages.at(-1);
    if (last?.role !== "user") { messages.push({ role: "user", content }); return; }
    if (typeof last.content === "string" && typeof content === "string") { last.content = `${last.content}\n\n${content}`; return; }
    const parts = (value: string | ContentPart[]): ContentPart[] => (typeof value === "string" ? [{ type: "text", text: value }] : value);
    last.content = [...parts(last.content), ...parts(content)];
  };
  if (body.background) addUser(body.background);
  if (prefix.body.summary) addUser(prefix.body.summary);
  for (const event of path) if (event.kind === "user" && [body.carries ?? []].flat().includes(event.id)) addUser(contentOf(event, body.vision));

  /** Some backends refuse anything between a call and its result, so what the app adds meanwhile waits for the last result. */
  const open = new Set<string>();
  const held: string[] = [];
  // What was written under a beginning from an earlier version is sent as it was then, or the cache of every open conversation would be lost.
  const asBefore = body.vision === undefined;
  const asText = prefix.body.protocol === "shell" || body.describeCalls === true;
  /** Whether the model that is asked now wrote what comes next. */
  let own = true;
  const ids = new Map<string, string>();
  const writtenUnder = (event: ConversationEvent | undefined) => { if (event?.kind === "prefix") own = asBefore || sameModel(event.body.model, prefix.body.model); };
  writtenUnder(path[start]);
  const release = () => { open.clear(); for (const text of held.splice(0)) addUser(text); };
  for (const event of path.slice(start + 1)) {
    if (event.kind === "user" || event.kind === "assistant") release();
    switch (event.kind) {
      case "prefix": writtenUnder(event); break;
      case "user": addUser(contentOf(event, body.vision)); break;
      case "notice":
        held.push(`<notice>${event.body.text}</notice>`);
        if (!open.size) release();
        break;
      case "assistant": {
        for (const call of event.body.toolCalls) open.add(call.id);
        if (asText) {
          // In the plain-text protocol the reply already holds its command as text; calls from before the switch are described.
          const described = !body.describeCalls && event.body.text.includes("```") ? "" : event.body.toolCalls.map((call) => `[Used ${call.name} ${call.arguments}]`).join("\n");
          const content = [event.body.text, described].filter(Boolean).join("\n");
          if (content) messages.push({ role: "assistant", content });
          break;
        }
        for (const { id } of event.body.toolCalls) ids.set(id, own ? id : plainId(id));
        const calls: ToolCall[] = event.body.toolCalls.map((call) => ({ id: ids.get(call.id) ?? call.id, type: "function", function: { name: call.name, arguments: historyArguments(call.arguments) } }));
        if (!event.body.text && !calls.length) break;
        messages.push({
          role: "assistant", content: event.body.text,
          ...(body.resendReasoning && own && event.body.reasoning ? { reasoning_content: event.body.reasoning } : {}),
          ...(calls.length ? { tool_calls: calls } : {}),
        });
        break;
      }
      case "tool": {
        const content = collapsed.has(event.id) ? collapsedLine(event) : event.body.text;
        if (asText) addUser(`<output>\n${content}\n</output>`);
        else messages.push({ role: "tool", tool_call_id: ids.get(event.body.callId) ?? event.body.callId, content });
        open.delete(event.body.callId);
        if (!open.size) release();
        break;
      }
      default: break;
    }
  }
  release();
  return { prefix, body, messages };
}

/** `start`: calls that the person asked for with messages nothing has answered yet, in the order of the messages. */
export type NextStep = { step: "model" } | { step: "start"; calls: { name: string; arguments: string }[] } | { step: "tools"; calls: EventOf<"assistant">["body"]["toolCalls"] } | { step: "done" };

/** What a branch needs next. Derived only from its events, so work can resume after a restart. */
export function nextStep(path: readonly ConversationEvent[]): NextStep {
  const answered = new Set<string>();
  const unanswered = path.slice(path.findLastIndex((event) => event.kind === "assistant" || event.kind === "tool") + 1);
  const starts = unanswered.flatMap((event) => (event.kind === "user" && event.body.start ? [{ name: event.body.start.tool, arguments: event.body.start.arguments }] : []));
  if (starts.length) return { step: "start", calls: starts };
  for (const event of path.toReversed()) {
    if (event.kind === "tool") { answered.add(event.body.callId); continue; }
    if (event.kind === "user") return { step: "model" };
    if (event.kind === "notice" && /^(correction|go-on(:.*)?)$/s.test(event.body.label)) return { step: "model" };
    if (event.kind === "assistant") {
      if (!event.body.toolCalls.length) return { step: "done" };
      const calls = event.body.toolCalls.filter((call) => !answered.has(call.id));
      return calls.length ? { step: "tools", calls } : { step: "model" };
    }
  }
  return { step: "done" };
}

/** The call a plain-text reply holds. Only the first block counts, so a command quoted inside a file is never run. */
export function blockCall(text: string, files: boolean): { name: "run" | "write"; args: Record<string, string> } | undefined {
  const opening = files ? /^(`{3,})write[ \t]+(\S.*?)[ \t]*\r?\n/m.exec(text) : null;
  const command = shellCommand(opening ? text.slice(0, opening.index) : text);
  if (command) return { name: "run", args: { command } };
  if (!opening) return undefined;
  const rest = text.slice(opening.index + opening[0].length);
  const end = new RegExp(`^${opening[1]}[ \\t]*\\r?$`, "m").exec(rest);
  // Without its end the file was cut off, and half a file is worse than none.
  return end ? { name: "write", args: { path: opening[2] as string, content: rest.slice(0, end.index) } } : undefined;
}

/** In the plain-text protocol the model writes one shell command per turn in a fenced block. */
export function shellCommand(text: string): string | undefined {
  const blocks = [...text.matchAll(/```(?:sh|bash|shell|console)[ \t]*\r?\n([\s\S]*?)```/g)];
  const command = blocks[0]?.[1]?.trim().replace(/^\$ /gm, "");
  return command || undefined;
}
