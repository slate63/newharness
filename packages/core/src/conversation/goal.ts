import type { Conversation, ConversationEvent } from "@newharness/protocol";
import { goOnNotice, isStep } from "./progress.ts";
import type { EventOf } from "./store.ts";

/** So often in a row the model is asked whether the goal holds, without a tool result that worked, before the work pauses. */
const mostChecks = 2;
/** In a chat the replies themselves are the work and seldom use a tool, so nothing but the number of questions says when to pause. */
const mostChecksInChat = 10;
export const checksAllowed = (kind: Conversation["kind"]): number => (kind === "chat" ? mostChecksInChat : mostChecks);

export const goalNotice = (goal: string): EventOf<"notice">["body"] => ({ label: "goal", goal, text: `The user set a goal for this work: ${goal}\nWork until it holds. When you think you are done you will be asked whether it does.` });
export const clearNotice: EventOf<"notice">["body"] = { label: "goal:clear", text: "The user took the goal away. Finish what you are doing and report." };
export const checkNotice = (goal: string): EventOf<"notice">["body"] => ({
  label: "goal:check",
  text: `The user's goal is: ${goal}\nDoes it hold now? Begin your reply with exactly "Goal reached" or "Goal not reached", then give the reason in one or two sentences. If it is not reached, go on working in the same reply.`,
});
export const goalLeft = 'Paused with the goal not reached. Say what to do differently, or choose "Go on".';

/** The goal that stands. `checks`: how often the model was asked about it since something last worked or the person last wrote. */
export type Goal = { text: string; checks: number };
/** Marks of markdown and quoting before the words do not count. */
const reached = /^[\s*_#>"'`]*goal reached(?![a-z0-9])/i;

/** The goal that stands at the end of the path. Read from the events alone, so a restart or a fork changes nothing. */
export function goalOn(path: readonly ConversationEvent[]): Goal | undefined {
  let goal: Goal | undefined;
  /** The next step is the answer to a check. */
  let asked = false;
  for (const event of path) {
    if (event.kind === "notice") {
      const { label } = event.body;
      if (label === "goal") { goal = { text: event.body.goal ?? "", checks: 0 }; asked = false; }
      else if (label === "goal:clear") { goal = undefined; asked = false; }
      else if (label === "goal:check" && goal) { goal.checks++; asked = true; }
      else if (label === goOnNotice.label && goal) goal.checks = 0;
    } else if (event.kind === "tool") {
      if (event.body.ok && goal) goal.checks = 0;
    } else if (event.kind === "user") {
      asked = false;
      if (goal) goal.checks = 0;
    } else if (isStep(event) && event.kind === "assistant") {
      // A reply that also calls a tool is no verdict: the work goes on.
      if (asked && !event.body.toolCalls.length && reached.test(event.body.text)) goal = undefined;
      asked = false;
    }
  }
  return goal;
}

export const swarmNotice: EventOf<"notice">["body"] = { label: "swarm", text: "The user wants helpers to do this side by side. Split it into tasks that do not change the same files, hand all of them over in one delegate call, then check and join the reports. If it cannot be split, say why and do it yourself." };
export const swarmAgain: EventOf<"notice">["body"] = { label: "swarm:again", text: "You have not handed this to helpers. Do it now with one delegate call, or say why it cannot be split." };

/** Whether helpers ran, whatever became of them. A call of `delegate` that was refused has neither their reports nor, in its short form, the task. */
const helpersRan = ({ name, detail }: EventOf<"tool">["body"]): boolean => name === "delegate" && typeof detail === "object" && detail !== null && ("reports" in detail || "task" in detail);
/** Whether the person's last message asked for helpers, none got the task, and the model has not been sent back for it yet. */
export function swarmOwed(path: readonly ConversationEvent[]): boolean {
  const since = path.slice(path.findLastIndex((event) => event.kind === "user") + 1);
  const wanted = since.findIndex((event) => event.kind === "notice" && event.body.label === swarmNotice.label);
  return wanted >= 0 && !since.slice(wanted + 1).some((event) =>
    (event.kind === "tool" && helpersRan(event.body)) || (event.kind === "notice" && event.body.label === swarmAgain.label));
}
