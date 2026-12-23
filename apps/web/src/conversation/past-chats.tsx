import { routeAddress } from "../state/route.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import type { PastChat } from "./describe-call.ts";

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
