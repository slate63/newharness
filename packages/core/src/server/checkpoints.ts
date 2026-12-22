import { join } from "node:path";
import type { UserSpace } from "../users/space.ts";
import { Checkpoints } from "../workspace/checkpoints.ts";
import type { Services } from "./services.ts";

/** The snapshot store of one conversation. */
export function checkpointsOf(s: Services, space: UserSpace, conversationId: string): Checkpoints | undefined {
  const conversation = space.conversation(conversationId);
  if (conversation.kind !== "agent" || !conversation.workspaceId || !s.sandbox().available) return undefined;
  return new Checkpoints(s.workspaceManager.folder(space, conversation.workspaceId), join(space.conversationFolder(conversationId), "checkpoints"));
}
