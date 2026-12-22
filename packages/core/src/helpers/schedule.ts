import type { HelperProgress } from "@newharness/protocol";
import type { PrivateSource } from "../permissions/private-material.ts";
import { clash, type HelperTask } from "./plan.ts";

export type TaskState = HelperProgress["tasks"][number]["state"];
export type Outcome = { state: Extract<TaskState, "done" | "failed" | "skipped" | "stopped">; text: string; turns: number; /** What the helper read of the person's own, which counts for whoever gets its report. */ private?: PrivateSource[] };
export type Report = Outcome & Pick<HelperTask, "id" | "helper">;
export type Place = {
  /** Stops this task, alone or with all the others. */
  signal: AbortSignal;
  /** Waits for a person. Meanwhile another task may use this helper's place. */
  away: <T>(wait: () => Promise<T>) => Promise<T>;
};

/**
 * Starts each task the moment everything it needs is done, there is a place for it and nobody else is changing its files.
 * `run` answers with how the task ended. If it throws, everything is stopped and the error is passed on.
 */
export async function schedule(tasks: readonly HelperTask[], options: {
  atOnce: () => number; signal: AbortSignal; run: (task: HelperTask, needed: Report[], place: Place) => Promise<Outcome>; changed?: (id: string, state: TaskState, outcome?: Outcome) => void;
  /** Is given the way to stop one task, which answers once the task has ended, or with nothing when it already had. */
  stopper?: (stop: (id: string) => Promise<void> | undefined) => void;
}): Promise<Report[]> {
  const reports = new Map<string, Report>();
  const running = new Map<string, HelperTask>();
  const alone = new Map<string, AbortController>();
  /** Who waits for a task to end after stopping it. */
  const ending = new Map<string, (() => void)[]>();
  /** Helpers that have their answer and want their place back. Each says whether it still does. */
  const returning: (() => boolean)[] = [];
  const stop = new AbortController();
  const changed = (id: string, state: TaskState, outcome?: Outcome) => options.changed?.(id, state, outcome);
  let taken = 0;
  let fault: { error: unknown } | undefined;
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });

  /** A setting that cannot be read must not leave the call hanging. */
  const atOnce = () => { try { return Math.max(1, options.atOnce()); } catch { return 1; } };
  const free = () => stop.signal.aborted || taken < atOnce();
  const settle = (task: HelperTask, outcome: Outcome) => { reports.set(task.id, { id: task.id, helper: task.helper, ...outcome }); changed(task.id, outcome.state, outcome); for (const tell of ending.get(task.id) ?? []) tell(); };
  const notStarted: Outcome = { state: "stopped", text: "Not started, because the work was stopped.", turns: 0 };
  const waiting = () => tasks.filter((task) => !reports.has(task.id) && !running.has(task.id));

  const advance = () => {
    while (returning.length && free()) if (returning.shift()?.()) taken++;
    if (stop.signal.aborted) for (const task of waiting()) settle(task, notStarted);
    // One task that is skipped can mean that another is, so this goes on until nothing changes.
    for (let more = true; more; ) {
      more = false;
      for (const task of waiting()) {
        const failed = task.needs.map((id) => reports.get(id)).filter((report) => report && report.state !== "done") as Report[];
        if (!failed.length) continue;
        settle(task, { state: "skipped", text: `Not started, because it needs ${failed.map(({ id, state }) => `${id}, which ${state === "failed" ? "failed" : `was ${state}`}`).join(", and ")}.`, turns: 0 });
        more = true;
      }
    }
    for (const task of waiting()) {
      if (!free()) break;
      if (running.has(task.id)) continue;
      if (task.needs.every((id) => reports.has(id)) && ![...running.values()].some((other) => clash(task, other))) void start(task);
    }
    if (!running.size && reports.size === tasks.length) finish();
  };

  const start = async (task: HelperTask): Promise<void> => {
    let holds = true;
    let asking = 0;
    let back: Promise<void> | undefined;
    const own = new AbortController();
    alone.set(task.id, own);
    const signal = AbortSignal.any([stop.signal, own.signal]);
    taken++;
    running.set(task.id, task);
    changed(task.id, "running");
    const takeBack = async () => {
      if (free()) { taken++; holds = true; }
      else await new Promise<void>((resolve) => {
        // One that is stopped while it waits here ends at once, without a place.
        signal.addEventListener("abort", () => resolve(), { once: true });
        returning.push(() => { resolve(); return (holds = running.has(task.id) && !signal.aborted); });
      });
      back = undefined;
    };
    const away: Place["away"] = async (wait) => {
      asking++;
      if (holds) { holds = false; taken--; changed(task.id, "asking"); advance(); }
      try { return await wait(); } finally {
        if (--asking === 0 && !holds && running.has(task.id) && !signal.aborted) { await (back ??= takeBack()); if (running.has(task.id) && !signal.aborted) changed(task.id, "running"); }
      }
    };
    try {
      settle(task, await options.run(task, task.needs.map((id) => reports.get(id) as Report), { signal, away }));
    } catch (error) {
      fault ??= { error };
      settle(task, { state: "failed", text: "Something went wrong inside the server.", turns: 0 });
      stop.abort(error);
    }
    running.delete(task.id);
    if (holds) taken--;
    advance();
  };

  options.stopper?.((id) => {
    const task = tasks.find((entry) => entry.id === id);
    if (!task || reports.has(id)) return undefined;
    const ended = new Promise<void>((resolve) => { ending.set(id, [...(ending.get(id) ?? []), resolve]); });
    if (running.has(id)) alone.get(id)?.abort(new Error("Stopped."));
    else { settle(task, notStarted); advance(); }
    return ended;
  });
  stop.signal.addEventListener("abort", advance, { once: true });
  const stopAll = () => stop.abort(new Error("Stopped."));
  if (options.signal.aborted) stopAll(); else options.signal.addEventListener("abort", stopAll, { once: true });
  for (const { id } of waiting()) changed(id, "waiting");
  advance();
  try { await finished; } finally { options.signal.removeEventListener("abort", stopAll); }
  if (fault) throw fault.error;
  return tasks.map((task) => reports.get(task.id) as Report);
}
