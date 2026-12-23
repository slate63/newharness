import type { UserSpace } from "../users/space.ts";
import type { StoredConversation } from "./store.ts";

/**
 * Whether the commands of a conversation may reach no host at all, whatever its workspace allows. It is set when the conversation is made and nothing
 * lifts it. It holds for a helper of such work too, and for one whose work is gone, because nobody can say then what held for that.
 */
export function hostsClosed(space: UserSpace, { hostsClosed: closed, parentId }: Pick<StoredConversation, "hostsClosed" | "parentId">): boolean {
  if (closed) return true;
  if (!parentId) return false;
  return !space.has(parentId) || hostsClosed(space, space.conversation(parentId));
}
