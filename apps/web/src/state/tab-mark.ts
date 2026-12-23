import type { Conversation } from "@newharness/protocol";

/** How many conversations of the list hold something the person has not seen. */
export const countUnread = (byId: Record<string, Conversation>): number => Object.values(byId).filter((conversation) => conversation.unread && !conversation.archived).length;

/** Puts the number before the tab's title, and a mark on its icon while there is one. */
export function markTab(title: string, unread: number): void {
  document.title = unread > 0 ? `(${unread}) ${title}` : title;
  document.querySelector("link[rel=icon]")?.setAttribute("href", unread > 0 ? "/icon-mark.svg" : "/icon.svg");
}
