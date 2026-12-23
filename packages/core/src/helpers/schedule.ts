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
/** Where a helper's model runs, and how many may work there together. */
export type Host = { key: string; most: number };
/** With hosts, this many may work in all, also when the work's own connection takes fewer. */
const mostOnSeveralHosts = 4;

/**
 * Starts each task the moment everything it needs is done, there is a place for it and nobody else is changing its files.
 * `run` answers with how the task ended. If it throws, everything is stopped and the error is passed on.
 */
export async function schedule(tasks: readonly HelperTask[], options: {
  atOnce: () => number; signal: AbortSignal; run: (task: HelperTask, needed: Report[], place: Place) => Promise<Outcome>; changed?: (id: string, state: TaskState, outcome?: Outcome) => void;
  /** Is given the way to stop one task, which answers once the task has ended, or with nothing when it already had. */
  stopper?: (stop: (id: string) => Promise<void> | undefined) => void;
  /** The host of a task's model. Without this, all tasks count together and `atOnce` is the limit. */
  place?: (task: HelperTask) => Host;
}): Promise<Report[]> {
  const reports = new Map<string, Report>();
  const running = new Map<string, HelperTask>();
  const alone = new Map<string, AbortController>();
  /** Who waits for a task to end after stopping it. */
  const ending = new Map<string, (() => void)[]>();
  /** Who has a place, and on which host. A task is in here once or not at all, so no place can be given back twice. */
  const taken = new Map<string, { task: HelperTask; key: string }>();
  /** Helpers that have their answer and want their place back, in the order of their answers. `go` lets one go on, with a place or without. */
  const returning = new Map<string, { task: HelperTask; go: () => void }>();
  const stop = new AbortController();
  const changed = (id: string, state: TaskState, outcome?: Outcome) => options.changed?.(id, state, outcome);
  let fault: { error: unknown } | undefined;
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });

  /** A setting that cannot be read must not leave the call hanging. */
  const atOnce = () => { try { return Math.max(1, options.atOnce()); } catch { return 1; } };
  const hostOf = (task: HelperTask): Host => {
    if (!options.place) return { key: "", most: atOnce() };
    try { const { key, most } = options.place(task); return { key, most: Math.max(1, most) }; } catch { return { key: "", most: 1 }; }
  };
  /** Takes a place if there is one. While several connections lead to one host, the smallest of their numbers counts. */
  const take = (task: HelperTask): boolean => {
    const { key, most } = hostOf(task);
    const there = [...taken.values()].filter((other) => other.key === key);
    if (taken.size >= (options.place ? Math.max(mostOnSeveralHosts, atOnce()) : atOnce())) return false;
    if (there.length >= Math.min(most, ...there.map((other) => hostOf(other.task).most))) return false;
    taken.set(task.id, { task, key });
    return true;
  };
  /** Ends the waiting for a place. */
  const goOn = (id: string) => { const entry = returning.get(id); returning.delete(id); entry?.go(); };
  const settle = (task: HelperTask, outcome: Outcome) => { reports.set(task.id, { id: task.id, helper: task.helper, ...outcome }); changed(task.id, outcome.state, outcome); for (const tell of ending.get(task.id) ?? []) tell(); };
  const notStarted: Outcome = { state: "stopped", text: "Not started, because the work was stopped.", turns: 0 };
  const waiting = () => tasks.filter((task) => !reports.has(task.id) && !running.has(task.id));

  const advance = () => {
    /** Hosts where somebody waits to come back. New work there would keep it waiting. */
    const wanted = new Set<string>();
    for (const { task } of [...returning.values()]) {
      const { key } = hostOf(task);
      if (!wanted.has(key) && take(task)) goOn(task.id); else wanted.add(key);
    }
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
      // Starting one can already have started or ended others.
      if (running.has(task.id) || reports.has(task.id) || wanted.has(hostOf(task).key)) continue;
      if (task.needs.every((id) => reports.has(id)) && ![...running.values()].some((other) => clash(task, other)) && take(task)) void start(task);
    }
    if (!running.size && reports.size === tasks.length) finish();
  };

  /** The task has its place already. */
  const start = async (task: HelperTask): Promise<void> => {
    let asking = 0;
    const own = new AbortController();
    alone.set(task.id, own);
    const signal = AbortSignal.any([stop.signal, own.signal]);
    // One that is stopped while it waits for its place ends at once, without one.
    signal.addEventListener("abort", () => goOn(task.id), { once: true });
    running.set(task.id, task);
    changed(task.id, "running");
    const away: Place["away"] = async (wait) => {
      asking++;
      // It asks again before it had its place back: until the new answer it needs none.
      goOn(task.id);
      if (taken.delete(task.id)) { changed(task.id, "asking"); advance(); }
      try { return await wait(); } finally {
        if (--asking === 0 && running.has(task.id) && !signal.aborted && !taken.has(task.id)) {
          if (!take(task)) await new Promise<void>((go) => { returning.set(task.id, { task, go }); });
          if (taken.has(task.id)) changed(task.id, "running");
        }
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
    taken.delete(task.id);
    goOn(task.id);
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
