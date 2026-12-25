import type { SharedCopy } from "@newharness/protocol";
import { holdsWebText } from "../conversation/web-text.ts";
import { notFound, UserError } from "../errors.ts";
import { isShelf } from "../items/shelf.ts";
import { looksSecret } from "../memory/memories.ts";
import type { Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { largestCopy, mostItems, mostMessages } from "./store.ts";

const tooLarge = (): UserError => new UserError("refused", "This is larger than 3 MB, so it cannot be shared. Share a single item instead.");
/** Asked before something is shared that looks like it holds a password or key. */
export const secretQuestion = "This looks like a password or key. Share it anyway?";
const mostSecretsNamed = 20;

/**
 * Exactly what others would be shown of a chat, or with `itemId` of one item: a copy as it is now.
 * Of a chat it holds the branch that is shown, what the person and the assistant wrote, and the newest version of each item. It leaves out attached files,
 * tool calls and their results, reasoning, notices, instructions, memories, sources, other branches, and the names of projects, workspaces and files.
 * Of an item it holds title, kind, language and the newest version, and neither its versions, nor what was entered in it, nor its chat.
 * `revision` and `endsAt` are those of a copy that is not shared yet.
 */
export function copyOf(s: Pick<Services, "panel" | "accounts">, space: UserSpace, conversationId: string, itemId?: string): SharedCopy {
  const conversation = space.conversation(conversationId);
  // Its texts are only in memory and in a folder that is wiped. A copy would keep what the person was told is never kept.
  if (conversation.incognito) throw new UserError("refused", "A private chat cannot be shared.");
  const base = { by: s.accounts.user(space.id)?.username ?? "", at: now(), revision: 1, endsAt: null };
  const shown = (id: string): SharedCopy["items"][number] => {
    const { type, title, language } = s.panel.get(space, conversationId, id);
    return { type, title, language, content: s.panel.content(space, conversationId, id).content };
  };
  if (itemId !== undefined) {
    const item = shown(itemId);
    return { ...base, kind: "item", title: item.title, messages: [], items: [item], webText: s.panel.hasWebText(space, conversationId, itemId) };
  }
  // The library is no chat.
  if (isShelf(space, conversationId)) throw notFound("conversation");
  const messages = space.storeFor(conversationId).path(conversationId).flatMap((event): SharedCopy["messages"] => {
    if (event.kind === "user") {
      const files = event.body.attachments.length;
      return [{ role: "user", text: event.body.text, at: event.at, leftOut: files === 0 ? [] : [files === 1 ? "1 file was attached and is not shared." : `${files} files were attached and are not shared.`] }];
    }
    return event.kind === "assistant" && event.body.text ? [{ role: "assistant", text: event.body.text, at: event.at, leftOut: [] }] : [];
  });
  if (messages.length > mostMessages) throw new UserError("refused", "This chat has more than 2,000 messages, so it cannot be shared. Share a single item instead.");
  const listed = s.panel.list(space, conversationId);
  if (listed.length > mostItems) throw new UserError("refused", "This chat has more than 50 items, so it cannot be shared. Share a single item instead.");
  // Before their texts are read, which together could be far more than a copy may hold.
  if (listed.reduce((sum, item) => sum + item.bytes, 0) > largestCopy) throw tooLarge();
  return {
    ...base, kind: "chat", title: conversation.title || "Conversation", messages, items: listed.map(({ id }) => shown(id)),
    // It says that there is such text, and names no page.
    webText: holdsWebText(space, conversationId) || listed.some(({ id }) => s.panel.hasWebText(space, conversationId, id)),
  };
}

/** The copy as it is stored, or a refusal when it is too large for one message to a browser. */
export function packed(copy: SharedCopy): string {
  const text = JSON.stringify(copy);
  if (Buffer.byteLength(text) > largestCopy) throw tooLarge();
  return text;
}

/** Every text that others read in a copy. */
export const textsOf = (copy: SharedCopy): string[] => [copy.title, ...copy.messages.map((message) => message.text), ...copy.items.flatMap((item) => [item.title, item.content])];

/** The lines of a copy that look like a password or key, shortened, at most twenty. */
export function secretsIn(copy: SharedCopy): string[] {
  const found = new Set<string>();
  for (const text of textsOf(copy)) {
    for (const line of text.split("\n")) {
      if (!looksSecret(line)) continue;
      found.add(line.trim().slice(0, 200));
      if (found.size >= mostSecretsNamed) return [...found];
    }
  }
  return [...found];
}
