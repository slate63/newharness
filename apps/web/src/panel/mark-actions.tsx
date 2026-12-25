import type { PanelItem } from "@newharness/protocol";
import { changedMeanwhile, longestPassage } from "../state/about.ts";
import { attempt, call } from "../state/calls.ts";
import { changeDraft } from "../state/drafts.ts";
import { leaveEditor, saveNow, startEdit, textOf } from "../state/item-edits.ts";
import { route } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { closePanel } from "../state/view.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";
import type { Piece } from "./piece.ts";

const words = strings.items.marking;

/** What was marked, and how to tell that it still stands there: by the hash of the text that was drawn, or by the words that were marked in the editor. */
export type Marked = Piece & ({ hash: string } | { words: string });

/** The passage as the server has it now. What the frame says is a place and nothing more, so the words are always taken from the text itself. */
async function passage(item: PanelItem, marked: Marked): Promise<{ text: string; hash: string }> {
  const { id, conversationId, title } = item;
  await saveNow(id);
  const { content, hash } = await call("panel.content", { conversationId, id });
  const text = content.slice(marked.from, marked.to);
  if (("hash" in marked ? hash !== marked.hash : text !== marked.words) || marked.to > content.length || !text.trim()) throw changedMeanwhile(title);
  return { text, hash };
}

/** On a phone the message box is behind the panel, which goes. */
const showBox = (): void => { if (!matchMedia("(min-width: 801px)").matches) closePanel(); };
/** Puts a passage above the message box of the item's chat. */
function putAbove({ id, conversationId, title }: PanelItem, text: string, place: { baseHash: string } & (Piece | { part: string })): void {
  changeDraft(conversationId, (draft) => ({ ...draft, about: { title, text, marked: { itemId: id, ...place } } }));
  showBox();
}
/** Puts the request into the message box, behind what is there. The person sends it. */
export function askForSheet(conversationId: string): void {
  const request = strings.items.entered.askSheetText;
  changeDraft(conversationId, (draft) => (draft.text.includes(request) ? draft : { ...draft, text: [draft.text.trimEnd(), request].filter(Boolean).join("\n\n") }));
  showBox();
}
const askAbout = async (item: PanelItem, marked: Marked): Promise<void> => {
  const { text, hash } = await passage(item, marked);
  putAbove(item, text, { baseHash: hash, from: marked.from, to: marked.to });
};
/** A part of a page, as the page shows it. The server looks for it in the source. */
export const askAboutPart = (item: PanelItem, part: string, hash: string): void => putAbove(item, part, { baseHash: hash, part });

/** Gets a passage ready to be edited by itself. */
export async function startPiece(item: PanelItem, marked: Marked): Promise<Piece> {
  const { id, title } = item;
  // First of all, because an edit without an open editor ends as soon as everything is saved.
  const { text } = await passage(item, marked);
  await startEdit(item);
  if (textOf(id).slice(marked.from, marked.to) !== text) {
    leaveEditor(id);
    throw changedMeanwhile(title);
  }
  return { from: marked.from, to: marked.to };
}

/** Whether the chat of this item is the one beside the panel. In the library there is no message that could carry a passage. */
export const useCanAsk = ({ conversationId }: Pick<PanelItem, "conversationId">): boolean => useStore(route, (here) => here.screen === "conversation" && here.id === conversationId);

/** What can be done with a marked passage. */
export function MarkActions({ item, marked, onAsked, edit }: { item: PanelItem; marked: Marked; onAsked?: () => void; /** Where a passage can be edited by itself. */ edit?: { blocked: string | null; open: (piece: Piece) => void } | undefined }) {
  const canAsk = useCanAsk(item);
  const isTooLong = marked.to - marked.from > longestPassage;
  return (
    <span className="mark-actions" role="group" aria-label={words.marked}>
      {canAsk && isTooLong && <span className="help" role="status">{words.tooLong}</span>}
      {edit && <ActionButton small blocked={edit.blocked} action={() => attempt(async () => edit.open(await startPiece(item, marked)))}>{words.editHere}</ActionButton>}
      {canAsk && !isTooLong && <ActionButton small look="primary" action={() => attempt(async () => { await askAbout(item, marked); onAsked?.(); })}>{words.ask}</ActionButton>}
    </span>
  );
}
