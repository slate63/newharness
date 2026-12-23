import type { ConversationEvent, ModelRef } from "@newharness/protocol";
import { holdsOutsideText } from "../conversation/outside-text.ts";
import { asSource, plainName } from "../conversation/source.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { holdsWebText, markWebText } from "../conversation/web-text.ts";
import { cardLine } from "../permissions/leaving.ts";
import type { Services } from "../server/services.ts";
import { isOutsideText, isWebText } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import { outsideMachines } from "./allow.ts";
import { chatAsText, lookUntil, pathOf, pickPast } from "./past.ts";

/** At most so many chats, and together this part of the window. */
const mostChats = 3, partOfWindow = 0.05;
/** A link to a chat as the message box writes it, also to one of its messages. */
const link = /\]\(#\/c\/([0-9a-z]+)(?:\/[0-9a-z]+)?\)/g;
const notice = /^past-chat(?:-foreign|-named|-refused|-outside)?:(.*)$/;
const refusal = "The user linked a chat that cannot be read here.";

/** The ids of the chats that a text links, each once. */
export const pickedChats = (text: string): string[] => [...new Set([...text.matchAll(link)].map((match) => match[1] ?? ""))].slice(0, mostChats);

/** The chats linked in messages that nobody has answered yet, and of which nothing was said to the model since. */
function awaited(space: UserSpace, path: readonly ConversationEvent[]): string[] {
  const open = path.slice(path.findLastIndex((event) => event.kind === "assistant" && event.body.finish !== "tools") + 1);
  // Only what the person wrote: the task of a job can be the assistant's.
  const links = open.flatMap((event, index) => (event.kind === "user" && !isOutsideText(space.db, event.body.text) && !isWebText(space.db, event.body.text) ? pickedChats(event.body.text).map((id) => ({ id, index })) : []));
  const told = ({ id, index }: { id: string; index: number }) => open.slice(index + 1).some((event) => event.kind === "notice" && notice.exec(event.body.label)?.[1] === id);
  return [...new Set(links.filter((each) => !told(each)).map(({ id }) => id))].slice(0, mostChats);
}

/** The longest beginning of a text that fits. */
function beginning(text: string, fits: (text: string) => boolean): string {
  if (fits(text)) return text;
  let [least, most] = [0, text.length];
  while (most - least > 1) { const middle = Math.floor((least + most) / 2); if (fits(text.slice(0, middle))) least = middle; else most = middle; }
  // Not between the two halves of a character.
  return text.slice(0, least).replace(/[\ud800-\udbff]$/, "");
}
/** The title, how it began, and the newest messages that still fit. */
function shortened({ text, lineOf }: ReturnType<typeof chatAsText>, fits: (text: string) => boolean, fitsFirst: (text: string) => boolean): string {
  if (fits(text)) return text;
  const lines = text.split("\n");
  // A message begins with the line that says who wrote it and when, below an empty one.
  const starts = [...lineOf.values()].map((line) => line - 2);
  const messages = starts.map((from, index) => lines.slice(from, (starts[index + 1] ?? lines.length + 1) - 1).join("\n"));
  const opening = [lines.slice(0, (starts[0] ?? lines.length + 1) - 1).join("\n"), beginning(messages[0] ?? "", fitsFirst), "[...]"];
  const join = (newest: readonly string[]): string => [...opening, ...newest].join("\n\n");
  const newest: string[] = [];
  for (const message of messages.slice(1).reverse()) {
    if (!fits(join([message, ...newest]))) break;
    newest.unshift(message);
  }
  const last = messages.length > 1 && newest.length === 0 ? beginning(messages.at(-1) ?? "", (part) => fits(join([part]))) : "";
  return beginning(join(last ? [last] : newest), fits);
}

type Notice = Extract<ConversationEvent, { kind: "notice" }>["body"];
/** Before each request: the text of the chats that the person linked and that the model has not been given, or why it is not there. */
export function givePicked(s: Services, space: UserSpace, conversation: StoredConversation, append: (notice: Notice) => unknown): void {
  // What a helper is asked was written by the assistant.
  if (conversation.parentId) return;
  const ids = awaited(space, space.storeFor(conversation.id).path(conversation.id));
  if (ids.length === 0) return;
  const { models, window, callsTools } = s.engine.answering(space, conversation.id);
  const outside = outsideMachines(s, space, conversation.id, models).length > 0;
  for (const id of ids) append(noticeFor(s, space, conversation, id, { outside, callsTools, models, room: Math.floor((window * partOfWindow) / ids.length) }));
}

function noticeFor(s: Services, space: UserSpace, conversation: StoredConversation, id: string, { outside, callsTools, models, room }: { outside: boolean; callsTools: boolean; models: readonly ModelRef[]; room: number }): Notice {
  const chat = pickPast(space, conversation, id);
  if (!chat) return { label: `past-chat-refused:${id}`, text: refusal };
  const title = plainName(cardLine(chat.title)) || "Conversation", path = pathOf(id), named = `The user linked the chat "${title}"`;
  if (outside && !callsTools) return { label: `past-chat-outside:${id}`, text: refusal };
  if (outside && !space.settings().pastChats) return { label: `past-chat-refused:${id}`, text: `${named}, but it was not given to you, because looking through earlier chats is off.` };
  // Reading it asks first.
  if (outside) return { label: `past-chat-named:${id}`, text: `${named}. To read it, use read with the path ${path}.` };
  const whole = (text: string): string => `${named}. Its text, shortened:\n${asSource(title, text, { path })}`;
  // What a model is known to take counts, and never less than is usual.
  const within = (text: string, most: number): boolean => estimateTokens(text) <= most && models.every(({ model }) => estimateTokens(text, model) <= most);
  const text = shortened(chatAsText(space, id, lookUntil(space, conversation, id)), (part) => within(part, room) && within(whole(part), room), (part) => within(part, room / 4));
  // Text of the web stays that when it comes by way of another chat.
  if (holdsWebText(space, id)) markWebText(s, space, conversation.id);
  return { label: `past-chat${holdsOutsideText(s, space, id) ? "-foreign" : ""}:${id}`, text: whole(text) };
}

const given = (path: readonly ConversationEvent[]): Notice[] => path.flatMap((event) => (event.kind === "notice" && /^past-chat(-foreign)?:/.test(event.body.label) ? [event.body] : []));
/** Whether a chat was given that holds text the person did not write. */
export const givenForeign = (path: readonly ConversationEvent[]): boolean => given(path).some(({ label }) => label.startsWith("past-chat-foreign:"));
/** The chats whose text was given, by the names they had then. */
export const givenNames = (path: readonly ConversationEvent[]): string[] => given(path).map(({ text }) => `the chat "${/^The user linked the chat "([^"\n]*)"/.exec(text)?.[1] ?? "Conversation"}"`);
