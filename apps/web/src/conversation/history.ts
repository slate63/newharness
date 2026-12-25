import { type ConversationEvent, copiedUpTo, type OtherName, otherNames, type ToolCall } from "@newharness/protocol";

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
  | { type: "user"; key: string; event: EventOf<"user">; versions: Versions | null; refused: ReadonlySet<string>; /** It came with a chat that somebody shared, who wrote it. */ isCopied: boolean }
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
  const copied = copiedUpTo(events);
  // A branch may start with a prefix the user does not see, so its switcher moves to the next message.
  let versions: Versions | null = null;
  const path = visiblePath(events, head);
  const names = otherNames(path);
  const refused = new Set(path.flatMap((event) => (event.kind === "notice" ? (event.body.pictures ?? []) : [])));
  for (const event of path) {
    versions = versionsOf(event, children) ?? versions;
    switch (event.kind) {
      case "user":
        items.push({ type: "user", key: event.id, event, versions, refused, isCopied: event.seq < copied });
        reply = null;
        versions = null;
        // The model was not given what was copied from a shared chat as messages, so it cannot answer one again.
        userEventId = event.seq < copied ? null : event.id;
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
const isHidden = (event: Marker): boolean => (event.kind === "prefix" && event.body.reason === "start") || (event.kind === "notice" && (event.body.label === "hint" || event.body.label === "spoken" || (event.body.label.startsWith("shown:") && !event.body.text)));

function attachResult(steps: Step[], result: EventOf<"tool">): void {
  for (const step of steps.toReversed()) {
    const use = step.type === "assistant" ? step.tools.find((tool) => tool.call.id === result.body.callId && !tool.result) : undefined;
    if (use) {
      use.result = result;
      return;
    }
  }
}

/** Whether the newest event of the branch is a whole answer. The word that the work is over comes a moment after it. */
export function isAnswered(events: ConversationEvent[], head: string | null): boolean {
  const newest = visiblePath(events, head).at(-1);
  return newest?.kind === "assistant" && newest.body.finish !== "tools";
}

/** The server paused the work by itself, so "Go on" is offered. Nobody stopped it. */
export const offersGoOn = (finish: EventOf<"assistant">["body"]["finish"], problem: string | undefined): boolean => finish === "stopped" && problem?.startsWith("Paused ") === true;

/** The end of what may be spoken now: the last finished sentence or line after `from`, or -1 when there is none. */
export function speakableEnd(text: string, from: number): number {
  const fresh = text.slice(from);
  const match = /^[\s\S]*(?:[.!?:]["')\]*_]*\s|\n)/.exec(fresh);
  return match ? from + match[0].length : -1;
}

const labelOfComments = /^comments:(\d+)$/;
/** How many comments on lines went along with a message. They stand among the things the model was told right after it. */
export function commentsWith(events: ConversationEvent[], messageId: string): number {
  const byId = new Map(events.map((event) => [event.id, event]));
  for (const event of events) {
    const [, count] = (event.kind === "notice" && labelOfComments.exec(event.body.label)) || [];
    if (count === undefined) continue;
    let from: ConversationEvent | undefined = event;
    while (from?.kind === "notice" && from.parentId !== null) from = byId.get(from.parentId);
    if (from?.id === messageId) return Number(count);
  }
  return 0;
}

/** Reading out Markdown marks and whole code blocks helps nobody. */
export function speakableText(markdown: string, codeBlock: string): string {
  return withoutLinks(withoutTags(withoutCode(markdown, codeBlock)))
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\|)\s?/gm, "")
    .replace(/[*_`|]+/g, "")
    .trim();
}

// Each of these goes over the text once. A reply can repeat text that was written to be slow to read.

/** Puts a word in the place of each block of code. One that does not end goes on to the end of the text. */
function withoutCode(text: string, codeBlock: string): string {
  const fences = [...text.matchAll(/```|~~~/g)], begins = text.length - text.trimStart().length;
  /** Where the line ends behind which only blanks stand before the fence, or -1. Not before `from`. */
  const lineBefore = (fence: number, from: number): number => {
    let blanks = fence;
    while (blanks > from && /\s/.test(text.charAt(blanks - 1))) blanks--;
    const line = text.slice(blanks, fence).indexOf("\n");
    return line < 0 ? -1 : blanks + line;
  };
  let read = "", from = 0, opening: string | null = null;
  for (const { 0: mark, index } of fences) {
    if (index < from || (opening !== null && mark !== opening)) continue;
    const line = lineBefore(index, from), first = opening === null && index === begins;
    if (line < 0 && !first) continue;
    if (opening === null) {
      read += text.slice(from, first ? 0 : line) + (first ? "" : "\n") + codeBlock;
      opening = mark;
    } else opening = null;
    from = index + mark.length;
  }
  return opening === null ? read + text.slice(from) : read;
}

/** Taking one tag out can join the text around it into another, which goes too. */
function withoutTags(text: string): string {
  let left = text;
  // Nobody writes more tags into each other than this.
  for (let times = 0; times < 20; times++) {
    const before = left;
    left = withoutTagsOnce(left);
    if (left === before) return left;
  }
  return withoutNestedTags(left);
}

/** Takes out what runs from the beginning of a tag to the next closing bracket. */
function withoutTagsOnce(text: string): string {
  let read = "", from = 0;
  for (let open = text.indexOf("<"); open >= 0; open = text.indexOf("<", open + 1)) {
    if (!/[a-z]/i.test(text.charAt(text.charAt(open + 1) === "/" ? open + 2 : open + 1))) continue;
    const close = text.indexOf(">", open);
    // Behind the last closing bracket no tag ends.
    if (close < 0) break;
    read += text.slice(from, open);
    from = close + 1;
    open = close;
  }
  return read + text.slice(from);
}

function withoutNestedTags(text: string): string {
  const kept: string[] = [];
  /** Where in `kept` the tag begins that is not closed yet. */
  let open = -1;
  for (const character of text) {
    if (character === ">" && open >= 0) {
      kept.length = open;
      open = -1;
      continue;
    }
    if (open < 0 && /[a-z]/i.test(character)) {
      const start = kept.length - (kept.at(-1) === "/" ? 2 : 1);
      if (kept[start] === "<") open = start;
    }
    kept.push(character);
  }
  return kept.join("");
}

/** Leaves of each link and picture only its words. */
function withoutLinks(text: string): string {
  let read = "", from = 0;
  for (let open = text.indexOf("["); open >= 0; open = text.indexOf("[", from)) {
    const close = text.indexOf("]", open);
    const end = close < 0 ? -1 : text.indexOf(")", close);
    if (end < 0) break;
    if (text.charAt(close + 1) === "(") {
      read += text.slice(from, open > from && text.charAt(open - 1) === "!" ? open - 1 : open) + text.slice(open + 1, close);
      from = end + 1;
    } else {
      read += text.slice(from, close + 1);
      from = close + 1;
    }
  }
  return read + text.slice(from);
}
