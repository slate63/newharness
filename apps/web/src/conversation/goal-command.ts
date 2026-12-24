import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { changeDraft } from "../state/drafts.ts";
import type { Toast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import type { ChatCommand } from "./chat-command.ts";

/** Tells the person a line. An error stays until it is dismissed. */
export type Show = (tone: Toast["tone"], text: string) => void;

const words = strings.goal;

/** Why a `/goal` cannot go from a screen whose conversation does not exist yet, where it would reach the model as words, or null for any other message. */
export function earlyGoal(command: ChatCommand | null, agent: boolean): string | null {
  if (command?.name !== "goal") return null;
  return agent ? words.sayFirst : words.agentOnly;
}

/** `/goal` shows the goal, `/goal clear` removes it, and anything else is the new condition. */
export async function goalCommand(id: string, rest: string, show: Show): Promise<void> {
  if (!rest) {
    const conversation = conversations.get().byId[id];
    if (conversation?.kind === "chat" || conversation?.archived) return show("error", words.agentOnly);
    return show("info", conversation?.goal ? words.line(conversation.goal) : words.none);
  }
  // The box is empty by now, so what could not be set goes back into it.
  const giveBack = (): void => changeDraft(id, (draft) => (draft.text ? draft : { ...draft, text: `/goal ${rest}` }));
  if (rest.length > 2000) {
    giveBack();
    return show("error", words.tooLong);
  }
  await attempt(() => call("conversations.setGoal", { id, goal: rest.toLowerCase() === "clear" ? null : rest }), (problem) => { giveBack(); show("error", problem); });
}
