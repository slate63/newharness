import { join } from "node:path";
import type { UserSpace } from "../users/space.ts";
import { Checkpoints } from "../workspace/checkpoints.ts";
import type { Services } from "./services.ts";

/** The snapshot store of one conversation. There is none for an offered folder: others work in it too, and putting it back as a whole would undo their work. */
export function checkpointsOf(s: Services, space: UserSpace, conversationId: string): Checkpoints | undefined {
  const conversation = space.conversation(conversationId);
  if (conversation.kind !== "agent" || !conversation.workspaceId || !s.sandbox().available) return undefined;
  if (!s.workspaceExists(space, conversation.workspaceId) || s.workspaceManager.offeredName(space, conversation.workspaceId) !== undefined) return undefined;
  return new Checkpoints(s.workspaceManager.folder(space, conversation.workspaceId), join(space.conversationFolder(conversationId), "checkpoints"));
}
