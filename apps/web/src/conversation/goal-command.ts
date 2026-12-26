import { mostGoalLetters } from "@newharness/protocol";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { changeDraft } from "../state/drafts.ts";
import type { Toast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import type { ChatCommand } from "./chat-command.ts";

/** Tells the person a line. An error stays until it is dismissed. */
export type Show = (tone: Toast["tone"], text: string) => void;

const words = strings.goal;

/** The condition of a `/goal` that begins a conversation, or why it cannot be sent. Neither for any other message. */
export function firstGoal(command: ChatCommand | null): { goal: string | null; refusal: string | null } {
  if (command?.name !== "goal") return { goal: null, refusal: null };
  const { rest } = command;
  if (!rest || rest.toLowerCase() === "clear") return { goal: null, refusal: words.noCondition };
  return rest.length > mostGoalLetters ? { goal: null, refusal: words.tooLong } : { goal: rest, refusal: null };
}

/** `/goal` shows the goal, `/goal clear` removes it, and anything else is the new condition. */
export async function goalCommand(id: string, rest: string, show: Show): Promise<void> {
  if (!rest) {
    const conversation = conversations.get().byId[id];
    if (conversation?.archived) return show("error", words.archived);
    return show("info", conversation?.goal ? words.line(conversation.goal) : words.none);
  }
  // The box is empty by now, so what could not be set goes back into it.
  const giveBack = (): void => changeDraft(id, (draft) => (draft.text ? draft : { ...draft, text: `/goal ${rest}` }));
  if (rest.length > mostGoalLetters) {
    giveBack();
    return show("error", words.tooLong);
  }
  await attempt(() => call("conversations.setGoal", { id, goal: rest.toLowerCase() === "clear" ? null : rest }), (problem) => { giveBack(); show("error", problem); });
}
