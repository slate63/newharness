import type { MessageAbout, PanelItem, Params } from "@newharness/protocol";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";

/** A passage of an item that a message is about, until the message is sent. `text` is what it says, for the person; `marked` is what the server takes. */
export type DraftAbout = { title: string; text: string; marked: NonNullable<Params<"conversations.send">["about"]> };
/** The server takes no longer passage, and never cuts one. */
export const longestPassage = 8000;

export const changedMeanwhile = (title: string): RequestError => new RequestError("conflict", strings.items.marking.changed(title || strings.panel.untitled));

/** The passage of a message that was sent, for sending it once more. Null when its item or that version is not there any more. */
export function aboutAgain(about: MessageAbout | undefined, items: readonly PanelItem[]): DraftAbout | null {
  if (!about) return null;
  const { itemId, title, text, from } = about;
  const baseHash = items.find(({ id }) => id === itemId)?.versions.find(({ number }) => number === about.version)?.hash;
  if (baseHash === undefined) return null;
  return { title, text, marked: { itemId, baseHash, ...(from === null ? { part: text } : { from, to: from + text.length }) } };
}

/** The same passage in a fork, whose items are copies with ids of their own. */
export function aboutInFork(about: DraftAbout, items: readonly PanelItem[]): DraftAbout {
  const copy = items.find(({ title, versions }) => title === about.title && versions.at(-1)?.hash === about.marked.baseHash);
  if (!copy) throw changedMeanwhile(about.title);
  return { ...about, marked: { ...about.marked, itemId: copy.id } };
}
