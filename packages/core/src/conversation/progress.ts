import type { ConversationEvent } from "@newharness/protocol";
import { todoOn } from "../tools/todo.ts";
import type { EventOf } from "./store.ts";

/** What a look at the latest steps found. `steps`: how many there were since the run began. `still`: why the work stands still, if it does. */
export type Look = { steps: number; still: "failing" | "repeating" | "nothing-new" | null };
/** A look comes every so many steps, and `again` steps after a warning, which then needs half as many results to judge. */
export const looking = { every: 40, again: 10, failedShare: 0.6, results: 10, sameCall: 6 } as const;

export const progressNotice: EventOf<"notice">["body"] = { label: "progress", text: "Your last steps brought nothing new. Stop and think: say what you know, then try another way, or end and report what is missing." };
export const goOnNotice: EventOf<"notice">["body"] = { label: "go-on", text: "The person looked at your work and wants you to go on." };
export const standsStill = (steps: number): string => `Paused after ${steps} steps, because the last ones brought nothing new. Say what to do differently, or choose "Go on".`;
export const atLimit = (steps: number): string => `Paused after ${steps} steps. Send a message to let it continue, or choose "Go on".`;

export const listLeft = (steps: number, { left, of }: OpenList): string => `Paused after ${steps} steps with ${left} of ${of} tasks left. Say what to do differently, or choose "Go on".`;
/** Tells the model to go on with its list. The tasks are not named: their words can come from a file or a page, and a notice speaks for the app. */
export const listNotice = ({ left, of }: OpenList): EventOf<"notice">["body"] => ({
  label: "go-on:list",
  text: `${left} of ${of} tasks on your list are not done, and your reply ended the work. Go on with the next one now. Mark what is done with todo. If one cannot be done, take it off the list and say why. If only the user can decide something, call ask_user.`,
});

/** Whether the last thing that happened is a pause: one of the sentences above, or `goalLeft` in goal.ts. */
export function isPaused(path: readonly ConversationEvent[]): boolean {
  const last = path.findLast((event) => event.kind === "assistant" || event.kind === "user" || event.kind === "tool");
  return last?.kind === "assistant" && last.body.finish === "stopped" && (last.body.problem ?? "").startsWith("Paused ");
}

/** Where the run began: after the person's last message, or after they last let the work go on. */
const beginning = (path: readonly ConversationEvent[]): number => path.findLastIndex((event) => event.kind === "user" || (event.kind === "notice" && event.body.label === goOnNotice.label)) + 1;
/** A list with tasks to do. `sentBack`: how often the model was told to go on since it last finished one. */
export type OpenList = { left: number; of: number; sentBack: number };
/** So often the model is sent back to a list without finishing a task. */
export const mostSentBack = 2;

/**
 * The list the model left unfinished in what it did for the person's last message. A message that came in while it worked belongs to the same
 * work. Undefined when it has no open task, or did not touch the list, because the person may have asked for something else since.
 */
export function openList(path: readonly ConversationEvent[]): OpenList | undefined {
  let list: OpenList | undefined;
  let ended = false, sentBack = 0, fewest = Number.POSITIVE_INFINITY, mostDone = 0;
  const anew = () => { sentBack = 0; fewest = Number.POSITIVE_INFINITY; mostDone = 0; };
  for (const event of path) {
    if (event.kind === "assistant") ended = !event.body.toolCalls.length;
    else if (event.kind === "user") {
      if (ended) { list = undefined; anew(); }
      ended = false;
    } else if (event.kind === "notice" && event.body.label === goOnNotice.label) sentBack = 0;
    else if (event.kind === "notice" && event.body.label === "go-on:list") sentBack++;
    else if (event.kind === "tool" && event.body.name === "todo" && event.body.ok) {
      const items = todoOn([event]), left = items.filter(({ state }) => state !== "done").length, done = items.length - left;
      if (left < fewest || done > mostDone) sentBack = 0;
      fewest = Math.min(fewest, left);
      mostDone = Math.max(mostDone, done);
      if (!left) anew();
      list = { left, of: items.length, sentBack: 0 };
    }
  }
  return list?.left ? { ...list, sentBack } : undefined;
}

/** One answer of the model. A call that the person started is none, and neither is the note that a reply was stopped or failed. */
export const isStep = (event: ConversationEvent): boolean => event.kind === "assistant" && !event.body.startedBy && event.body.finish !== "stopped" && event.body.finish !== "failed";

/** How many of the newest steps are to be judged now, before the next one. Undefined when no look is due. From the events alone, so a restart changes nothing. */
export function lookDue(path: readonly ConversationEvent[]): number | undefined {
  let steps = 0;
  let next: number = looking.every;
  let span: number = looking.every;
  for (const event of path.slice(beginning(path))) {
    if (event.kind === "notice" && event.body.label === progressNotice.label) { span = looking.again; next = steps + span; }
    // The look that was due before this step let the work go on.
    else if (isStep(event) && ++steps > next) { span = looking.every; next += span; }
  }
  return steps === next ? span : undefined;
}

/** Steps that change something when they succeed. The side panel is also read, which is a step like any other. */
const changing = ["edit", "write", "panel", "delegate"];

/** Judges the newest `last` steps. */
export function look(path: readonly ConversationEvent[], last: number): Look {
  const begun = beginning(path);
  const run = path.slice(begun);
  const steps = run.filter(isStep);
  const judged = new Set(steps.slice(-last));
  const part = last < looking.every ? 2 : 1;

  /** The step and call that each id stands for by now. Some model programs use the same ids in every step. */
  const calls = new Map<string, { key: string; judged: boolean }>();
  const seen = new Set<string>();
  const same = new Map<string, number>();
  let list = JSON.stringify(todoOn(path.slice(0, begun)));
  let results = 0;
  let failed = 0;
  let moved = false;
  for (const event of run) {
    if (event.kind === "assistant") for (const { id, name, arguments: args } of event.body.toolCalls) calls.set(id, { key: JSON.stringify([name, args]), judged: judged.has(event) });
    if (event.kind !== "tool") continue;
    const { callId, name, ok, spill } = event.body;
    // The file that holds the whole of a long result is named after its call, so the name says nothing.
    const text = spill ? event.body.text.replaceAll(spill, "") : event.body.text;
    const now = name === "todo" && ok ? JSON.stringify(todoOn([event])) : list;
    const call = calls.get(callId);
    if (call?.judged) {
      results++;
      if (!ok) failed++;
      else if ((changing.includes(name) && (event.body.detail as { read?: unknown } | undefined)?.read !== true) || now !== list || !seen.has(text)) moved = true;
      const key = JSON.stringify([call.key, text]);
      same.set(key, (same.get(key) ?? 0) + 1);
    }
    list = now;
    seen.add(text);
  }
  const still = results >= looking.results / part && failed >= results * looking.failedShare ? "failing" : Math.max(0, ...same.values()) >= looking.sameCall / part ? "repeating" : moved ? null : "nothing-new";
  return { steps: steps.length, still };
}
