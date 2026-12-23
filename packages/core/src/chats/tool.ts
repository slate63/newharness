import type { ConversationEvent } from "@newharness/protocol";
import { holdsOutsideText } from "../conversation/outside-text.ts";
import { holdsWebText, markWebText } from "../conversation/web-text.ts";
import { UserError } from "../errors.ts";
import type { OfferedFind, ReadAddress } from "../feature.ts";
import { rootOf } from "../online/root.ts";
import { cardLine } from "../permissions/leaving.ts";
import type { Services } from "../server/services.ts";
import { notAllowedLine, type ToolContext, type ToolOutput } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { PastChatConsent } from "./allow.ts";
import { chatAsText, findPast, lookUntil, pastAnswer, searchPast } from "./past.ts";

/** A chat that was used. `eventId`: the first message named for it; null opens its end. */
export type UsedChat = { id: string; title: string; eventId: string | null };
/** Every answer carries this, also one that says no: without it the conversation would count as holding outside text although nothing was read. */
export type PastDetail = { builtIn: true; foreign: boolean; chats: UsedChat[]; notAllowed?: true };

const mostNamed = 5, wordsInSummary = 60;

/** Said by the app itself, with nothing of a chat in it. */
const refusal = (text: string, summary: string, notAllowed = false): ToolOutput => ({ ok: false, text, summary, detail: { builtIn: true, foreign: false, chats: [], ...(notAllowed ? { notAllowed: true } : {}) } satisfies PastDetail });
const noSuchChat = refusal("There is no such chat here.", "no such chat");

/** Searching and reading the person's earlier chats. Both are there in every conversation, and say so themselves where they may not be used. */
export function pastChats(services: Services): { find: OfferedFind; read: ReadAddress } {
  const consent = new PastChatConsent(services);

  /** Why nothing may be looked at, or nothing. */
  const closed = (space: UserSpace, id: string): ToolOutput | undefined => {
    if (space.conversation(rootOf(space, id)).incognito || space.conversation(id).incognito) return refusal("Earlier chats are not searched from an incognito chat.", "not from an incognito chat");
    return space.settings().pastChats ? undefined : refusal("Looking through earlier chats is off in the user's settings.", "switched off");
  };
  async function allowed(space: UserSpace, context: ToolContext): Promise<ToolOutput | undefined> {
    const { id } = context.conversation;
    const before = closed(space, id);
    if (before) return before;
    const answer = await consent.ask(space, context);
    // The card can have waited for days.
    return answer.ok ? closed(space, id) : refusal(answer.text, notAllowedLine(answer.text), true);
  }
  /** Text of the web stays that when it comes by way of another chat. Set before anything of it is returned. */
  const passOnMark = (space: UserSpace, id: string, chats: readonly { id: string }[]): void => { if (chats.some((chat) => holdsWebText(space, chat.id))) markWebText(services, space, id); };

  return {
    find: {
      kind: "conversations", describe: "what was said in the user's earlier chats; use it when they refer to one. The query can hold a time such as last week or 2026-11.",
      search: async (query, context) => {
        const space = services.spaces.get(context.userId), { conversation, outputCap } = context;
        const refused = await allowed(space, context);
        if (refused) return refused;
        const { text, chats } = pastAnswer(space, searchPast(services, space, conversation, query), outputCap);
        passOnMark(space, conversation.id, chats);
        const words = cardLine(query, wordsInSummary);
        return {
          text, summary: chats.length ? `found ${chats.length} earlier ${chats.length === 1 ? "chat" : "chats"} for "${words}"` : `found no earlier chat for "${words}"`,
          detail: { builtIn: true, foreign: chats.some((chat) => chat.foreign), chats: chats.map(({ id, title, passages }) => ({ id, title, eventId: passages[0]?.eventId ?? null })) } satisfies PastDetail,
        };
      },
    },
    read: {
      takes: (path) => /^\/conversations(\/|$)/.test(path), describe: "/conversations/... is an earlier chat that find named.",
      read: async (path, context) => {
        const space = services.spaces.get(context.userId), { conversation } = context;
        const refused = await allowed(space, context);
        if (refused) return refused;
        try {
          const chat = findPast(space, conversation, path);
          if (!chat) return noSuchChat;
          const { text } = chatAsText(space, chat.id, lookUntil(space, conversation, chat.id)), title = cardLine(chat.title) || "Conversation";
          const foreign = holdsOutsideText(services, space, chat.id);
          passOnMark(space, conversation.id, [chat]);
          return {
            text, summary: `read the chat "${title}"`, source: { name: title, facts: { path } },
            detail: { builtIn: true, foreign, chats: [{ id: chat.id, title: chat.title, eventId: null }] } satisfies PastDetail,
          };
        } catch (error) {
          // Deleted while it was looked up.
          if (error instanceof UserError && error.code === "not-found") return noSuchChat;
          throw error;
        }
      },
    },
  };
}

/** What a result says of earlier chats, or nothing when it is about something else. */
function usedIn(event: ConversationEvent): UsedChat[] {
  if (event.kind !== "tool" || (event.body.name !== "find" && event.body.name !== "read")) return [];
  return (event.body.detail as Partial<PastDetail> | null | undefined)?.chats ?? [];
}
/** The chats that a reply drew on: those found or read since the last finished one, each once, at the first message that was named. */
export function chatsOfReply(path: readonly ConversationEvent[]): UsedChat[] {
  const since = path.findLastIndex((event) => event.kind === "assistant" && event.body.finish !== "tools");
  const used = new Map<string, UsedChat>();
  for (const chat of path.slice(since + 1).flatMap(usedIn)) {
    const known = used.get(chat.id);
    if (!known) used.set(chat.id, chat); else if (known.eventId === null) used.set(chat.id, { ...known, eventId: chat.eventId });
  }
  return [...used.values()].slice(0, mostNamed);
}
/** Every chat whose text is in the conversation, for the cards that ask before anything leaves. */
export const chatsWithin = (path: readonly ConversationEvent[]): string[] => [...new Set(path.flatMap(usedIn).map((chat) => `the chat "${cardLine(chat.title) || "Conversation"}"`))];
