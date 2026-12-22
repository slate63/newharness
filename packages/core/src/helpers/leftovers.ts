import type { Engine } from "../conversation/engine.ts";
import type { UserSpace } from "../users/space.ts";

/** Helpers that a crash or a lost database left behind are removed, and the conversations they worked for learn that the work was cut short. */
export function clearLeftHelpers(space: UserSpace, engine: Engine): number {
  let count = 0;
  for (const { id, parentId } of space.conversations.all()) {
    if (!parentId || engine.isRunning(id) || engine.isRunning(parentId)) continue;
    if (space.conversations.has(parentId)) engine.closeOpenCalls(space, parentId, "The server stopped while helpers were at work, so this may have been done in part. Look at the files before doing it again.");
    space.deleteConversation(id);
    count++;
  }
  return count;
}
