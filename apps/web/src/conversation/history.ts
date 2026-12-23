import { type ConversationEvent, type OtherName, otherNames, type ToolCall } from "@newharness/protocol";

/** Pure work on a conversation's history: merging what arrives, finding the visible branch, and grouping it for display. */

export type EventOf<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;

/** Adds events by id and keeps them in the order the core recorded them. Returns the same array when nothing is new. */
export function mergeEvents(known: ConversationEvent[], arriving: ConversationEvent[]): ConversationEvent[] {
  const ids = new Set(known.map((event) => event.id));
  const fresh = arriving.filter((event) => !ids.has(event.id) && ids.add(event.id));
  if (fresh.length === 0) return known;
  return [...known, ...fresh].sort((a, b) => a.seq - b.seq);
}

export const lastSeq = (events: ConversationEvent[]): number | undefined => events.at(-1)?.seq;

/** The branch being shown: from the head up to the beginning, returned oldest first. */
export function visiblePath(events: ConversationEvent[], head: string | null): ConversationEvent[] {
  const byId = new Map(events.map((event) => [event.id, event]));
  const path: ConversationEvent[] = [];
  const seen = new Set<string>();
  for (let next = head; next !== null && !seen.has(next); ) {
    seen.add(next);
    const event = byId.get(next);
    if (!event) break;
    path.push(event);
    next = event.parentId;
  }
  return path.reverse();
}

export type Versions = { index: number; ids: string[] };

function versionsOf(event: ConversationEvent, children: Map<string | null, ConversationEvent[]>): Versions | null {
  // Two results of one step are never alternatives to each other.
  const siblings = (children.get(event.parentId) ?? []).filter((sibling) => sibling.kind !== "tool");
  if (event.kind === "tool" || siblings.length < 2) return null;
  return { index: siblings.findIndex((sibling) => sibling.id === event.id), ids: siblings.map((sibling) => sibling.id) };
}

export type Marker = EventOf<"prefix"> | EventOf<"trim"> | EventOf<"notice">;
export type ToolUse = { call: ToolCall; result: EventOf<"tool"> | null };
export type Step = { type: "assistant"; event: EventOf<"assistant">; tools: ToolUse[]; /** The program begins to answer with another model here. */ otherName?: OtherName | undefined } | { type: "marker"; event: Marker };
export type Item =
  /** `refused` holds the attachments that the model program did not take on this branch. */
  | { type: "user"; key: string; event: EventOf<"user">; versions: Versions | null; refused: ReadonlySet<string> }
  /** Everything the model did for one user message. `last` is the reply that ended it, if one has arrived. */
  | { type: "reply"; key: string; steps: Step[]; last: EventOf<"assistant"> | null; userEventId: string | null; versions: Versions | null }
  | { type: "marker"; key: string; event: Marker };

/** Groups the visible branch into user messages, replies with their tool calls, and markers between them. */
export function buildItems(events: ConversationEvent[], head: string | null): Item[] {
  const children = new Map<string | null, ConversationEvent[]>();
  for (const event of events) children.set(event.parentId, [...(children.get(event.parentId) ?? []), event]);

  const items: Item[] = [];
  let reply: Extract<Item, { type: "reply" }> | null = null;
  let userEventId: string | null = null;
  // A branch may start with a prefix the user does not see, so its switcher moves to the next message.
  let versions: Versions | null = null;
  const path = visiblePath(events, head);
  const names = otherNames(path);
  const refused = new Set(path.flatMap((event) => (event.kind === "notice" ? (event.body.pictures ?? []) : [])));
  for (const event of path) {
    versions = versionsOf(event, children) ?? versions;
    switch (event.kind) {
      case "user":
        items.push({ type: "user", key: event.id, event, versions, refused });
        reply = null;
        versions = null;
        userEventId = event.id;
        break;
      case "assistant":
        if (!reply) {
          reply = { type: "reply", key: event.id, steps: [], last: null, userEventId, versions: null };
          items.push(reply);
        }
        reply.versions ??= versions;
        versions = null;
        reply.steps.push({ type: "assistant", event, tools: event.body.toolCalls.map((call) => ({ call, result: null })), otherName: names.get(event.id) });
        reply.last = event;
        break;
      case "tool":
        attachResult(reply?.steps ?? [], event);
        break;
      default:
        if (isHidden(event)) break;
        // Between the steps of one reply a marker belongs to it; after a finished reply it stands alone.
        if (reply?.last?.body.finish === "tools") reply.steps.push({ type: "marker", event });
        else {
          items.push({ type: "marker", key: event.id, event });
          reply = null;
        }
    }
  }
  return items;
}

/** Things the model was told that say nothing to the reader. */
const isHidden = (event: Marker): boolean => (event.kind === "prefix" && event.body.reason === "start") || (event.kind === "notice" && event.body.label === "hint");

function attachResult(steps: Step[], result: EventOf<"tool">): void {
  for (const step of steps.toReversed()) {
    const use = step.type === "assistant" ? step.tools.find((tool) => tool.call.id === result.body.callId && !tool.result) : undefined;
    if (use) {
      use.result = result;
      return;
    }
  }
}

/** The end of what may be spoken now: the last finished sentence or line after `from`, or -1 when there is none. */
export function speakableEnd(text: string, from: number): number {
  const fresh = text.slice(from);
  const match = /^[\s\S]*(?:[.!?:]["')\]*_]*\s|\n)/.exec(fresh);
  return match ? from + match[0].length : -1;
}

/** Reading out Markdown marks and whole code blocks helps nobody. */
export function speakableText(markdown: string, codeBlock: string): string {
  let text = markdown.replace(/(^|\n)\s*(```|~~~)[\s\S]*?(\n\s*\2|$)/g, `$1${codeBlock}`);
  let before: string;
  // Taking one tag out can join the text around it into another.
  do {
    before = text;
    text = text.replace(/<\/?[a-z][^>]*>/gi, "");
  } while (text !== before);
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\|)\s?/gm, "")
    .replace(/[*_`|]+/g, "")
    .trim();
}
