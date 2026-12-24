import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { mayUse } from "./kinds.ts";

/** Whether a message such as `/swarm check every page` asks for helpers, and how many can work at once. It is refused here when nothing could be handed on, so that nothing is written down. */
export function swarmFromMessage(s: Services, space: UserSpace, conversation: StoredConversation, text: string): { atOnce: number } | undefined {
  const match = /^\/swarm(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  if (conversation.kind !== "agent" || conversation.mode === "plan" || !mayUse(conversation, "delegate")) throw new UserError("refused", "Helpers are for agent work outside plan mode.");
  if (!match[1]) throw new UserError("invalid", "Say what the helpers are to do.");
  return { atOnce: s.engine.helpersAtOnce(space, conversation) };
}
