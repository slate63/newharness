import type { ConversationEvent, MessageAbout, ParsedParams } from "@newharness/protocol";
import { asSource, plainName } from "../conversation/source.ts";
import { UserError } from "../errors.ts";
import type { Panel } from "../panel/panel.ts";
import type { UserSpace } from "../users/space.ts";

type Given = NonNullable<ParsedParams<"conversations.send">["about"]>;

const longest = 8000;

/** Where a text stands when it stands there exactly once. */
function onlyPlace(whole: string, text: string): number | null {
  const at = whole.indexOf(text);
  return at >= 0 && whole.indexOf(text, at + 1) < 0 ? at : null;
}

/**
 * The passage a person marked, as it is kept with their message, or why it cannot be taken. The conversation is marked here when the item can hold
 * text from the web, because from now on the message may reach the model. The version keeps its text, so that a change can be told from it later.
 */
export function resolveAbout(space: UserSpace, panel: Panel, conversationId: string, given: Given): MessageAbout {
  const { itemId } = given;
  const { title, outside } = panel.get(space, conversationId, itemId);
  const { version, content, hash } = panel.content(space, conversationId, itemId);
  if (hash !== given.baseHash) throw new UserError("conflict", `“${title}” has changed. Mark the passage again.`);
  let place: Pick<MessageAbout, "text" | "from">;
  if ("part" in given) {
    const text = given.part.replace(/\r\n?/g, "\n");
    place = { text, from: onlyPlace(content, text) };
  } else {
    const { from, to } = given;
    if (to - from > longest) throw new UserError("invalid", "Mark a shorter passage: at most 8,000 characters.");
    const text = content.slice(from, to);
    if (from >= to || to > content.length || !text.isWellFormed()) throw new UserError("invalid", `Mark the passage in “${title}” again.`);
    place = { text, from };
  }
  if (panel.hasWebText(space, conversationId, itemId)) panel.markWeb(space, conversationId);
  panel.markSeen(space, conversationId, itemId, version);
  return { itemId, version, title, ...place, outside };
}

/** What the model reads before the message. It is made from what is kept with the message alone, so it stays the same for ever. */
export const aboutText = ({ itemId, version, title, text, from }: MessageAbout): string =>
  `About this part of "${plainName(title)}" (item ${itemId}, version ${version}):\n${asSource(title, text)}${from === null ? "\nThis is how the page shows it. It can stand differently in the text of the item." : ""}`;

/** The passage that an `edit` of this item without `old_text` means. `used`: such an edit has replaced it already. */
export function pointedAt(path: readonly ConversationEvent[], itemId: string): { about: MessageAbout & { from: number }; used: boolean } | undefined {
  // Messages that were sent while the model worked are read together with the one before them.
  const last = path.findLastIndex((event) => event.kind === "user");
  const start = path.slice(0, Math.max(0, last)).findLastIndex((event) => event.kind === "assistant" && !event.body.toolCalls.length) + 1;
  const at = path.findLastIndex((event, index) => index >= start && event.kind === "user" && event.body.about !== undefined);
  const message = path[at];
  const about = message?.kind === "user" ? message.body.about : undefined;
  if (!about || about.from === null || about.itemId !== itemId) return undefined;
  const used = path.slice(at).some((event) => event.kind === "tool" && event.body.name === "panel" && (event.body.detail as { pointed?: unknown } | null | undefined)?.pointed === true);
  return { about: { ...about, from: about.from }, used };
}

/** Whether a passage stands where it was marked. `before` is the text it was marked in. */
export function stillStands({ from, text }: { from: number; text: string }, before: string, now: string): boolean {
  const to = from + text.length;
  // With the characters beside it: written on directly before or behind it, it is another passage.
  const around = (whole: string) => whole.slice(Math.max(0, from - 1), to + 1);
  if (now.slice(from, to) !== text || around(now) !== around(before)) return false;
  // The same words can stand in several places, and a change on both sides can have moved one of the others here.
  return now.slice(0, from) === before.slice(0, from) || now.slice(to) === before.slice(to) || (onlyPlace(before, text) !== null && onlyPlace(now, text) !== null);
}
