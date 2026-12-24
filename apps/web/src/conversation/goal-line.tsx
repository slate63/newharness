import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.goal;

/** The goal that stands, in one line above the message box. */
export function GoalLine({ id, goal }: { id: string; goal: string | null }) {
  if (goal === null) return null;
  return (
    <div className="goal-line">
      <span className="goal-text" title={goal}>{words.line(goal)}</span>
      <ActionButton small look="quiet" action={() => attempt(() => call("conversations.setGoal", { id, goal: null }))}>{words.clear}</ActionButton>
    </div>
  );
}
