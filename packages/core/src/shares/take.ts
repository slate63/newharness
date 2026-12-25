import type { SharedCopy, User } from "@newharness/protocol";
import { plainName, asSource } from "../conversation/source.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { shelfOf } from "../items/shelf.ts";
import { newConversation } from "../server/conversation-handlers.ts";
import type { Services } from "../server/services.ts";
import { newId, now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

/** How much of a shared chat the model is given when somebody goes on with it. */
const mostGiven = 8_000;
/** The label of the notice behind the copied messages. `copiedUpTo` goes by it, so that they never count as written by the person who goes on. */
const label = "shared-from";
const titled = "Its title: ";

/** The last messages of a copy that fit, as text for the model. Of a last one that is longer than all of that, its end. */
function lastOf(messages: SharedCopy["messages"], by: string): string {
  const kept: string[] = [];
  let left = mostGiven;
  for (const { role, text, leftOut } of messages.toReversed()) {
    const said = [`${role === "user" ? plainName(by) : "Assistant"}: ${text}`, ...leftOut.map((gap) => `[${gap}]`)].join("\n");
    const between = kept.length ? 2 : 0;
    if (said.length + between > left) {
      if (!kept.length) kept.push(said.slice(-left).toWellFormed());
      break;
    }
    kept.unshift(said);
    left -= said.length + between;
  }
  return kept.join("\n\n");
}

/** Makes an item of a copy the person's own. It keeps the marks of text that somebody else wrote. */
function take(s: Pick<Services, "panel" | "bus">, space: UserSpace, conversationId: string, copy: SharedCopy, item: SharedCopy["items"][number]): string {
  const made = s.panel.create(space, conversationId, item, "model", { outside: true, copied: true, webText: copy.webText });
  s.bus.toUser(space.id, { type: "panel.changed", item: made });
  return made.id;
}

/** The item of a copy goes into the person's library. */
export function keepItem(s: Pick<Services, "panel" | "bus">, space: UserSpace, copy: SharedCopy): { conversationId: string; itemId: string } {
  const [item] = copy.items;
  if (!item) throw new Error("The copy of an item holds none.");
  const conversationId = shelfOf(space);
  return { conversationId, itemId: take(s, space, conversationId, copy, item) };
}

/**
 * A new chat of the person's own with the messages and items of a shared one. It ends at the last answer. The messages are there to be read: the model
 * is given the last of them as text of somebody else, and never as something this person said. Nothing here waits, so nobody sees half of it.
 */
export function goOnWith(s: Services, user: User, space: UserSpace, copy: SharedCopy): StoredConversation {
  const messages = copy.messages.slice(0, copy.messages.findLastIndex(({ role }) => role === "assistant") + 1);
  const { id } = space.db.transaction(() => {
    const made = newConversation(s, user, space, { kind: "chat" });
    const store = space.storeFor(made.id);
    let parentId: string | null = null;
    for (const [seq, { role, text, at }] of messages.entries()) {
      const newest: string = newId();
      const event = { id: newest, conversationId: made.id, seq, parentId, at };
      store.putCopy(role === "user" ? { ...event, kind: "user", body: { text, attachments: [] } } : { ...event, kind: "assistant", body: { text, reasoning: "", toolCalls: [], model: "", finish: "stop" } });
      parentId = newest;
    }
    const notice = { id: newId(), conversationId: made.id, seq: messages.length, parentId, at: now() };
    store.putCopy({ ...notice, kind: "notice", body: { label, text: `Up to here a copy of a chat that ${plainName(copy.by)} shared with you.\n${titled}${plainName(copy.title)}` } });
    store.setHead(made.id, notice.id);
    // Somebody else's words say nothing about this person that would be worth remembering.
    space.db.run("INSERT INTO memory_reviews VALUES (?, ?)", made.id, notice.seq);
    // From then on every call of an MCP server asks, as in the chat it was copied from.
    return store.update(made.id, { title: copy.title, ...(messages.length ? { seed: asSource(`A chat shared by ${copy.by}`, lastOf(messages, copy.by)) } : {}), ...(copy.webText ? { webText: true } : {}) });
  });
  try {
    // The list of a chat begins with the newest.
    for (const item of copy.items.toReversed()) take(s, space, id, copy, item);
  } catch (error) { space.deleteConversation(id); throw error; }
  return space.conversation(id);
}

/** The titles of the shared chats that this one was copied from, whichever branch is shown. */
export const sharedChatsIn = (space: UserSpace, conversationId: string): string[] =>
  space.storeFor(conversationId).events(conversationId).flatMap((event) => (event.kind === "notice" && event.body.label === label ? [event.body.text.split(`\n${titled}`)[1] ?? ""] : []));
