import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.goal;

const clear = (id: string): Promise<unknown> =>
  attempt(async () => {
    await call("conversations.setGoal", { id, goal: null });
    // The line goes away with its button, so the focus moves to the message box instead of being lost.
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: true });
  });

/** The goal that stands, in one line above the message box. */
export function GoalLine({ id, goal }: { id: string; goal: string | null }) {
  if (goal === null) return null;
  return (
    <div className="goal-line">
      <span className="goal-text" title={goal}>{words.line(goal)}</span>
      <ActionButton small look="quiet" aria-label={words.clearLabel} action={() => clear(id)}>{words.clear}</ActionButton>
    </div>
  );
}
