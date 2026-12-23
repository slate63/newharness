import { blocksOf } from "@newharness/documents";
import type { CommentTarget, LineComment } from "@newharness/protocol";
import { useMemo } from "react";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { call, explain } from "./calls.ts";
import { openConversation } from "./open-conversation.ts";
import { route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { showToast } from "./toasts.ts";

const words = strings.comments;
/** The server's limits: characters of a quote, comments that go with one message, and characters of their quotes and texts together. */
const longestQuote = 4000;
const mostInMessage = 50;
const mostCharacters = 40_000;

/** The comments on lines in the open conversation. They wait on the server, so they are the same on every device. */
const empty: { conversationId: string | null; list: LineComment[] } = { conversationId: null, list: [] };
export const comments = createStore(empty);

/** The comment being written. `comment` is the one that is changed, or null for a new one. `shortened`: more lines were chosen than fit into a quote. */
export type OpenComment = { conversationId: string; target: CommentTarget; shortened: boolean; comment: LineComment | null };
export const commentBox = createStore<OpenComment | null>(null);
export const closeComment = (): void => commentBox.set(null);
onLeft(() => { comments.set(empty); closeComment(); });

/** Requests are numbered, so that an older answer that arrives late does not replace a newer one. */
let asked = 0;
let shown = 0;
export async function loadComments(conversationId: string): Promise<void> {
  if (comments.get().conversationId !== conversationId) comments.set({ conversationId, list: [] });
  const number = ++asked;
  try {
    const list = await call("comments.list", { conversationId });
    if (comments.get().conversationId !== conversationId || number < shown) return;
    shown = number;
    comments.set({ conversationId, list });
  } catch (error) {
    // Asked again after the reconnect. Of a conversation that is gone the screen itself tells.
    if (!(error instanceof RequestError && ["disconnected", "not-found"].includes(error.code))) showToast("error", explain(error));
  }
}
onPushed((event) => {
  if (event.type === "comments.changed" && event.conversationId === comments.get().conversationId) void loadComments(event.conversationId);
  if (event.type !== "conversation.deleted" || event.id !== commentBox.get()?.conversationId) return;
  closeComment();
  showToast("error", words.deleted);
});

const waitingIn = ({ conversationId, list }: typeof empty, id: string): LineComment[] => (conversationId === id ? list.filter((comment) => comment.state === "draft") : []);
/** Those that are not sent yet. */
export function useWaitingComments(conversationId: string): LineComment[] {
  const all = useStore(comments);
  return useMemo(() => waitingIn(all, conversationId), [all, conversationId]);
}

/** Takes the comments that wait for a message, as many at a time as go with one. For this page they are sent from now on; when sending fails, `loadComments` says which are not. */
export function takeComments(conversationId: string): string[][] {
  const parts: string[][] = [];
  let characters = 0;
  for (const { id, target, text } of waitingIn(comments.get(), conversationId)) {
    const length = target.quote.length + text.length;
    const last = parts.at(-1);
    if (last && last.length < mostInMessage && characters + length <= mostCharacters) { last.push(id); characters += length; }
    else { parts.push([id]); characters = length; }
  }
  if (parts.length) comments.set((state) => ({ ...state, list: state.list.map((comment) => ({ ...comment, state: "sent" })) }));
  return parts;
}

/** The target with as many of its lines as fit into a quote, none of them cut. Null when not even the first one does. */
export function fitting(target: CommentTarget): CommentTarget | null {
  if (target.quote.length <= longestQuote) return target;
  const end = target.quote.lastIndexOf("\n", longestQuote);
  if (end < 0) return null;
  const quote = target.quote.slice(0, end);
  return { ...target, quote, to: target.from + quote.split("\n").length - 1 };
}

/** The whole lines that a choice in a text touches, counted from 1. One that ends at the beginning of a line does not touch it. */
export function linesAt(text: string, from: number, to: number): Pick<CommentTarget, "from" | "to" | "quote"> {
  const last = to > from && text.charAt(to - 1) === "\n" ? to - 1 : to;
  const start = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  const end = text.indexOf("\n", last);
  const quote = text.slice(start, end < 0 ? text.length : end);
  const first = text.slice(0, start).split("\n").length;
  return { from: first, to: first + quote.split("\n").length - 1, quote };
}
/** What a comment on each part of a plan is about, one for each block that is drawn. */
export const partsOfPlan = (eventId: string, text: string): CommentTarget[] =>
  blocksOf(text).map((block) => ({ kind: "plan", path: "", side: "new", hash: "", eventId, ...linesAt(text, block.from, block.to) }));

/** Whether a conversation is on the screen that a comment could belong to. The last one stays open behind other pages. */
export const useCanComment = (): boolean => useStore(route, ({ screen }) => screen === "conversation");

/** Opens the box for a comment on these lines in the open conversation, or for one that is there already. */
export function openComment(target: CommentTarget, comment: LineComment | null = null): void {
  const conversationId = openConversation.get().current?.id;
  if (conversationId === undefined) return;
  const fits = fitting(target);
  if (!fits) return showToast("error", words.lineTooLong);
  commentBox.set({ conversationId, target: fits, shortened: fits !== target, comment });
}
