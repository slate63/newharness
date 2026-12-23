import type { ConversationEvent, PanelItem } from "@newharness/protocol";
import { asSource, plainName, quoteTag } from "../conversation/source.ts";
import type { EventOf } from "../conversation/store.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { markWebText } from "../conversation/web-text.ts";
import type { Panel } from "../panel/panel.ts";
import type { Services } from "../server/services.ts";
import { smallDiff } from "../tools/files.ts";
import type { UserSpace } from "../users/space.ts";

type Needs = Pick<Services, "engine" | "panel">;
type Notice = EventOf<"notice">["body"];
/** `version` is 0 for an item that is gone. */
export type News = Notice & { id: string; version: number };

/** What the news of one moment take together: this part of the window, and never more than so many tokens. */
const partOfWindow = 0.03, mostTokens = 2500;
/** Lines that differ. Looking for more would hold up the server, and they would hardly fit. */
const mostLines = 1000;
const kinds: Record<PanelItem["type"], string> = { markdown: "document", sheet: "sheet", slides: "slides", code: "code", html: "web page", svg: "SVG", diagram: "diagram" };
const about = /^panel(?:-outside|-added|-gone)?:([0-9a-z]+):(\d+)$/;

/** The version of each item that the model knows on this branch, from the last result or notice that names one. 0: it knows that the item is gone. */
export function knownVersions(path: readonly ConversationEvent[]): Map<string, number> {
  const known = new Map<string, number>();
  for (const event of path) {
    if (event.kind === "notice") { const [, id, version] = about.exec(event.body.label) ?? []; if (id) known.set(id, Number(version)); }
    if (event.kind !== "tool" || event.body.name !== "panel") continue;
    const { itemId, version } = (event.body.detail ?? {}) as { itemId?: unknown; version?: unknown };
    if (typeof itemId === "string" && typeof version === "number") known.set(itemId, version);
  }
  return known;
}

/** What the model last heard an item called, which is all that is left of one that is gone. */
function titleTold(path: readonly ConversationEvent[], id: string): string {
  for (const event of path.toReversed()) {
    if (event.kind === "tool" && event.body.name === "panel") {
      const { itemId, title } = (event.body.detail ?? {}) as { itemId?: unknown; title?: unknown };
      if (itemId === id && typeof title === "string") return title;
    }
    if (event.kind === "notice" && about.exec(event.body.label)?.[1] === id) { const title = /"([^"\n]*)" \(item /.exec(event.body.text)?.[1]; if (title !== undefined) return title; }
  }
  return "Untitled";
}

/** Whether the model can change a part of an item and read one. A conversation keeps the definition of `panel` that it began with, and in older ones it could not. */
export function canEdit(space: UserSpace, conversationId: string): boolean {
  const store = space.storeFor(conversationId);
  const prefix = store.path(conversationId).findLast((event) => event.kind === "prefix");
  if (!prefix) return true;
  const panel = store.prefix(prefix.id).tools.find((tool) => tool.function.name === "panel")?.function.parameters as { properties?: { action?: { enum?: string[] } } } | undefined;
  return panel?.properties?.action?.enum?.includes("edit") ?? false;
}
const rewrite = "Send the whole new text with action update.";
/** What the model has to do before it changes an item whose text it does not know. */
export const beforeChange = (space: UserSpace, conversationId: string): string => (canEdit(space, conversationId) ? "Read it with panel, action read, before you change it." : rewrite);

/** Who changed an item since the version the model knows: a model, on another branch, or only the person. Nobody when the text is the one it knows. */
export function changedBy({ versions }: PanelItem, knows: number | undefined): "model" | "user" | undefined {
  // Changed and put back: what the model knows is right.
  if (versions.find((each) => each.number === knows)?.hash === versions.at(-1)?.hash) return undefined;
  return versions.some((each) => each.number > (knows ?? 0) && each.by === "model") ? "model" : "user";
}

/** What the newest version changed of an earlier one. Nothing when that one is not kept any more, or when far too much changed. */
export function difference(panel: Panel, space: UserSpace, { conversationId, id, title }: PanelItem, from: number): string | undefined {
  try {
    const [before, after] = [panel.content(space, conversationId, id, from), panel.content(space, conversationId, id)];
    return smallDiff(plainName(title), before.content, after.content, mostLines);
  } catch { return undefined; }
}

/** What changed in the side panel that the model does not know on this branch. The items changed last come first. */
export function newsOf(s: Needs, space: UserSpace, conversationId: string): News[] {
  const path = space.storeFor(conversationId).path(conversationId);
  const known = knownVersions(path);
  const items = s.panel.list(space, conversationId);
  const changed = items.filter((item) => known.get(item.id) !== item.versions.at(-1)?.number);
  const gone = [...known].filter(([id, version]) => version > 0 && !items.some((item) => item.id === id)).map(([id]): News => ({
    id, version: 0, label: `panel-gone:${id}:0`, text: `The user deleted "${plainName(titleTold(path, id))}" (item ${id}).`,
  }));
  if (!changed.length) return gone;

  const edits = canEdit(space, conversationId);
  const readFirst = beforeChange(space, conversationId);
  const readLater = edits ? " Read it with panel, action read, when you need it." : "";
  const copied = s.panel.copied(space, conversationId);
  /** `whole`: the same with what changed in it, for as long as there is room. */
  const news = changed.flatMap((item): (News & { whole?: () => string | undefined })[] => {
    const { id, versions, outside } = item, newest = versions.at(-1), version = newest?.number ?? 0, title = plainName(item.title), knows = known.get(id);
    const told = (label: string, text: string) => ({ id, version, label: `${outside ? "panel-outside" : label}:${id}:${version}`, text });
    if (knows === undefined) {
      const named = `"${title}" (item ${id}, ${kinds[item.type]})`;
      if (versions[0]?.by === "user" || copied.some((each) => each.id === id)) return [told("panel-added", `The user added ${named} to this conversation.${readLater}`)];
      // Nobody but the model did anything to it, on a branch that is not this one.
      if (newest?.by !== "user") return [];
      return [told("panel-added", `The user changed ${named}, which was made on another branch of this conversation.${readLater}`)];
    }
    const by = changedBy(item, knows);
    if (!by) return [];
    const named = `"${title}" (item ${id})`;
    if (by === "model") return [told("panel", `${named} was changed on another branch of this conversation; it is now version ${version}. ${readFirst}`)];
    const whole = () => {
      const diff = difference(s.panel, space, item, knows);
      return diff && `The user changed ${named} themselves; it is now version ${version}:\n${outside ? asSource(title, diff) : quoteTag(diff, "notice")}\nKeep their change.${edits ? "" : ` ${rewrite}`}`;
    };
    return [{ ...told("panel", `The user changed much of ${named}. ${readFirst}`), whole }];
  });

  const { models, window } = s.engine.answering(space, conversationId);
  // What a model is known to take counts, and never less than is usual.
  const size = (text: string) => Math.max(estimateTokens(text), ...models.map(({ model }) => estimateTokens(text, model)));
  const all = [...news, ...gone];
  let room = Math.min(Math.floor(window * partOfWindow), mostTokens) - all.reduce((sum, { text }) => sum + size(text), 0);
  return all.map(({ whole, ...each }: News & { whole?: () => string | undefined }) => {
    const text = room > 0 ? whole?.() : undefined;
    const more = text === undefined ? 0 : size(text) - size(each.text);
    if (text === undefined || more > room) return each;
    room -= more;
    return { ...each, text };
  });
}

/** Before each request: tells the model what the person did in the side panel since it last heard. */
export function tellNews(s: Needs, space: UserSpace, conversationId: string, append: (notice: Notice) => unknown): void {
  // A helper works on a task of its own, and the conversation it works for is told.
  if (space.conversation(conversationId).parentId) return;
  for (const { id, version, label, text } of newsOf(s, space, conversationId)) {
    if (version > 0 && s.panel.hasWebText(space, conversationId, id)) markWebText(s, space, conversationId);
    append({ label, text });
    if (version > 0) s.panel.markSeen(space, conversationId, id, version);
  }
}
