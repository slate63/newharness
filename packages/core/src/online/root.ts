import type { UserSpace } from "../users/space.ts";

/** The conversation a helper works for, through any helpers between them. Of one that is no helper it is the conversation itself. */
export function rootOf(space: UserSpace, conversationId: string): string {
  const { parentId } = space.conversation(conversationId);
  return parentId ? rootOf(space, parentId) : conversationId;
}
