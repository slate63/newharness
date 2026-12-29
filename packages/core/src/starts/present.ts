import { rootOf } from "../online/root.ts";
import type { UserSpace } from "../users/space.ts";

/** Whether the person has written in this conversation, or in the one it helps, since it was begun for them. An API key is not the person. */
export const present = (space: UserSpace, conversationId: string): boolean => space.conversation(rootOf(space, conversationId)).attended === true;

/** The start that began this conversation, or the one it helps, also when the start is gone by now. */
export function startIdOf(space: UserSpace, conversationId: string): string | null {
  const row = space.db.get("SELECT body FROM jobs WHERE conversation_id = ?", rootOf(space, conversationId));
  return row ? ((JSON.parse(String(row.body)) as { scheduleId?: string | null }).scheduleId ?? null) : null;
}

/** Whether work goes on here that began by itself, and the person has not joined it. */
export const nobodyThere = (space: UserSpace, conversationId: string): boolean => startIdOf(space, conversationId) !== null && !present(space, conversationId);
