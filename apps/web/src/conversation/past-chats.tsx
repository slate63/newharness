import type { ReactNode } from "react";
import { routeAddress } from "../state/route.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import type { PastChat } from "./describe-call.ts";

const link = /\[([^[\]\n]+)\]\(#\/c\/([0-9a-z]+)(?:\/([0-9a-z]+))?\)/g;
/** What the message box writes for a chat that was picked. Square brackets would end the name. */
export const chatLink = (id: string, title: string): string => `[${(title || strings.menu.untitled).replace(/[\r\n]+/g, " ").replace(/\[/g, "(").replace(/\]/g, ")")}](${routeAddress({ screen: "conversation", id })})`;
/** A message of the person, as they wrote it, with the chats they picked as links. */
export function WithChatLinks({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(link)) {
    const [whole, title, id = "", eventId] = match;
    parts.push(text.slice(from, match.index), <a key={match.index} href={routeAddress({ screen: "conversation", id, ...(eventId && { eventId }) })}>{title}</a>);
    from = match.index + whole.length;
  }
  return <>{parts}{text.slice(from)}</>;
}

/** The quiet line for a chat that the person linked, by the label of its notice. */
export const linkedChatSaid: Record<string, string> = {
  "past-chat": strings.chats.given, "past-chat-foreign": strings.chats.given, "past-chat-named": strings.chats.named, "past-chat-refused": strings.chats.notGiven, "past-chat-outside": strings.chats.outside,
};

const Links = ({ chats }: { chats: readonly PastChat[] }) => chats.map(({ id, title, eventId }) => (
  <li key={id}><a href={routeAddress({ screen: "conversation", id, ...(eventId !== null && { eventId }) })}><bdi>{title || strings.menu.untitled}</bdi></a></li>
));

/** Below a step that looked through earlier chats: those it found, each at the message that was named. */
export function FoundChats({ chats }: { chats: readonly PastChat[] }) {
  return chats.length > 0 && <ul className="found-chats" aria-label={strings.chats.found}><Links chats={chats} /></ul>;
}

/** Below a reply: the earlier chats it drew on. */
export function FromChats({ chats }: { chats: readonly PastChat[] }) {
  return chats.length > 0 && <div className="from-chats"><Icon name="clock" size={14} /><strong>{strings.chats.from}:</strong><ul aria-label={strings.chats.from}><Links chats={chats} /></ul></div>;
}
