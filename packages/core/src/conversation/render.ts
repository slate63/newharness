import { readFile } from "node:fs/promises";
import type { ConversationEvent, ModelRef } from "@newharness/protocol";
import { type ChatMessage, type ContentPart, historyArguments, type ToolCall } from "@newharness/runtime";
import { modelName } from "../files/made.ts";
import { sha256 } from "../storage/ids.ts";
import type { EventOf, PrefixBody } from "./store.ts";

/** A picture that is named and not read yet: its bytes are loaded only for sending. `id`: the file it belongs to, which a scan's pages share. */
export type PicturePart = { type: "picture"; id: string; name: string; path: string; mediaType: string; width: number | null; height: number | null };
type Part = ContentPart | PicturePart;
export type RenderedMessage = Exclude<ChatMessage, { role: "user" }> | { role: "user"; content: string | Part[] };
export type Rendered = { prefix: EventOf<"prefix">; body: PrefixBody; messages: RenderedMessage[] };

const collapsedLine = (event: EventOf<"tool">) => `[Earlier ${event.body.name} result, collapsed: ${event.body.summary}]`;

/** `vision`: whether the model can be shown pictures. Undefined for a beginning from before that was noted. `leftOut`: pictures that it is not shown all the same. */
export type ContentOf = (event: EventOf<"user">, vision: boolean | undefined, leftOut: ReadonlySet<string>) => string | Part[];

/** The pictures that a result shows the model. */
export type PicturesOf = (event: EventOf<"tool">) => PicturePart[];

/** Loads the bytes of the pictures, just before a request goes out. */
export function loadPictures(messages: readonly RenderedMessage[]): Promise<ChatMessage[]> {
  const load = async (part: Part): Promise<ContentPart> =>
    (part.type === "picture" ? { type: "image_url", image_url: { url: `data:${part.mediaType};base64,${(await readFile(part.path)).toString("base64")}` } } : part);
  return Promise.all(messages.map(async (message): Promise<ChatMessage> =>
    (message.role === "user" ? { role: "user", content: typeof message.content === "string" ? message.content : await Promise.all(message.content.map(load)) } : message)));
}

export const sameModel = (a: ModelRef, b: ModelRef): boolean => a.connectionId === b.connectionId && a.model === b.model;
/**
 * Pictures on this branch that the program of this model did not accept, by default the model of the beginning in force. A branch where a model has seen
 * them keeps them, or what it was sent would change. That goes also for a model that comes back after another one was refused them.
 */
export function leftOutOf(path: readonly ConversationEvent[], model?: ModelRef): ReadonlySet<string> {
  const asked = model ?? path.findLast((event) => event.kind === "prefix")?.body.model;
  const found = new Set<string>();
  let by: ModelRef | undefined;
  for (const event of path) {
    if (event.kind === "prefix") by = event.body.model;
    else if (event.kind === "notice" && event.body.pictures && by && asked && sameModel(by, asked)) for (const id of event.body.pictures) found.add(id);
  }
  return found;
}
/** Some chat templates refuse the ids that other models give their calls. All take nine letters and digits. */
const plainId = (id: string): string => sha256(id).slice(0, 9);

/**
 * Turns a branch into the messages the model is sent. Pure and append-only: adding an event never changes
 * how the ones before it are rendered, which is what keeps the backend's prompt cache valid.
 */
export function render(path: readonly ConversationEvent[], prefixOf: (eventId: string) => PrefixBody, contentOf: ContentOf, picturesOf: PicturesOf = () => []): Rendered | undefined {
  const prefix = path.findLast((event) => event.kind === "prefix");
  if (!prefix || prefix.kind !== "prefix") return undefined;
  const body = prefixOf(prefix.id);
  const start = path.findIndex((event) => event.id === (body.since ?? prefix.id));
  const messages: RenderedMessage[] = [{ role: "system", content: body.system }];
  const leftOut = leftOutOf(path);
  const collapsed = new Set(path.slice(start).flatMap((event) => (event.kind === "trim" ? event.body.collapsed : [])));

  /** Consecutive user messages are joined, because some chat templates insist on turns. */
  const addUser = (content: string | Part[]) => {
    const last = messages.at(-1);
    if (last?.role !== "user") { messages.push({ role: "user", content }); return; }
    if (typeof last.content === "string" && typeof content === "string") { last.content = `${last.content}\n\n${content}`; return; }
    const parts = (value: string | Part[]): Part[] => (typeof value === "string" ? [{ type: "text", text: value }] : value);
    last.content = [...parts(last.content), ...parts(content)];
  };
  if (body.background) addUser(body.background);
  if (prefix.body.summary) addUser(prefix.body.summary);
  for (const event of path) if (event.kind === "user" && [body.carries ?? []].flat().includes(event.id)) addUser(contentOf(event, body.vision, leftOut));

  /** Some backends refuse anything between a call and its result, so what the app adds meanwhile waits for the last result. */
  const open = new Set<string>();
  const held: string[] = [];
  /** Pictures of the results since the last call, each once. They follow the last result, because a result itself can hold none. */
  const pictures = new Map<string, PicturePart>();
  // What was written under a beginning from an earlier version is sent as it was then, or the cache of every open conversation would be lost.
  const asBefore = body.vision === undefined;
  const asText = prefix.body.protocol === "shell" || body.describeCalls === true;
  /** Whether the model that is asked now wrote what comes next. */
  let own = true;
  const ids = new Map<string, string>();
  const writtenUnder = (event: ConversationEvent | undefined) => { if (event?.kind === "prefix") own = asBefore || sameModel(event.body.model, prefix.body.model); };
  writtenUnder(path[start]);
  const release = () => {
    open.clear();
    const [shown, hidden] = [true, false].map((wanted) => [...pictures.values()].filter(({ id }) => (body.vision === true && !leftOut.has(id)) === wanted)) as [PicturePart[], PicturePart[]];
    pictures.clear();
    const names = (parts: PicturePart[]) => parts.map(({ name }) => modelName(name)).join(", ");
    if (shown.length) addUser([{ type: "text", text: `Pictures from the results above, in order: ${names(shown)}.` }, ...shown]);
    if (hidden.length) addUser(`[Pictures from the results above that you cannot be shown: ${names(hidden)}.]`);
    for (const text of held.splice(0)) addUser(text);
  };
  for (const event of path.slice(start + 1)) {
    if (event.kind === "user" || event.kind === "assistant") release();
    switch (event.kind) {
      case "prefix": writtenUnder(event); break;
      case "user": addUser(contentOf(event, body.vision, leftOut)); break;
      case "notice":
        // What another model was not shown says nothing about this one.
        if (event.body.pictures && !own) break;
        if (isOnlyShown(event.body)) break;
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
        if (!collapsed.has(event.id)) for (const picture of picturesOf(event)) if (!pictures.has(picture.id)) pictures.set(picture.id, picture);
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

/** Whether a notice is for the person alone, whose label then begins with `shown:`. No model is ever sent one. */
export const isOnlyShown = ({ label }: { label: string }): boolean => label.startsWith("shown:");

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
    if (event.kind === "notice" && /^(correction|go-on(:.*)?|goal:check|swarm:again)$/s.test(event.body.label)) return { step: "model" };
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
