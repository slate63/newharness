import { rootOf } from "../online/root.ts";
import type { Services } from "../server/services.ts";
import { isWebText } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";

/**
 * Whether a conversation holds text from the web, which could be what makes the assistant do something. From then on no tool of an MCP server
 * runs without a question. It does when:
 * - it is marked. The mark is set before such text is given to the model, on the conversation and on the one it works for, and goes along to a fork
 *   and to work that continues it. It is never taken away, also not on another branch or when the helper that read the page is gone;
 * - its branch has a result from the web, a notice about research, or a message, such as a job's task, that the assistant wrote after it had read the web;
 * - the conversation it helps holds some.
 */
export function holdsWebText(space: UserSpace, conversationId: string): boolean {
  const { webText, parentId } = space.conversation(conversationId);
  if (webText || (parentId && holdsWebText(space, parentId))) return true;
  return space.storeFor(conversationId).path(conversationId).some((event) => {
    if (event.kind === "tool") return Boolean((event.body.detail as { web?: unknown } | null | undefined)?.web);
    if (event.kind === "notice") return event.body.label.startsWith("research:");
    return event.kind === "user" && isWebText(space.db, event.body.text);
  });
}

/** Marks a conversation, and the one it works for, as holding text from the web, and tells the browser. Called before the text is given to the model. */
export function markWebText(services: Pick<Services, "engine">, space: UserSpace, conversationId: string): void {
  for (const id of new Set([conversationId, rootOf(space, conversationId)])) {
    if (space.conversation(id).webText) continue;
    space.storeFor(id).update(id, { webText: true });
    services.engine.announce(space, id);
  }
}
