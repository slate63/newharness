import type { HelperActivity, HelperProgress, HelperStep, ToolCall } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { type HandedOn, helperReports, type HelperReport, helperTraces, loneTask, tasksOf, withLone } from "./describe-call.ts";
import type { EventOf } from "./history.ts";

const words = strings.tools;

/** One task of a `delegate` call as it is shown: what it was asked, and how far it is. `startedMs` and `ms` are null where that is not known. */
export type Row = HandedOn & {
  name: string; title: string; state: string; startedMs: number | null; ms: number | null; now: HelperActivity | null; said: string;
  report: HelperReport | null; steps: HelperStep[]; earlier: number;
};

const ended = new Set(["done", "failed", "skipped", "stopped", "interrupted"]);
export const hasEnded = ({ state }: Pick<Row, "state">): boolean => ended.has(state);
export const isAtWork = ({ state }: Pick<Row, "state">): boolean => state === "running" || state === "asking";

/** The first sentence or line of a task, as its title. */
export function titleOf(task: string): string {
  const line = task.trim().split("\n")[0]?.replace(/^(?:#{1,6}|[-*])\s+/, "").replace(/[*`]+/g, "") ?? "";
  const sentence = /^.{8,}?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return sentence.length > 100 ? `${sentence.slice(0, 99).trimEnd()}…` : sentence;
}

/**
 * The tasks of a call. While it runs they come from `progress`, and `since` is how long ago that arrived; afterwards from the result.
 * Nothing when there is no map to show, such as for a list that was refused.
 */
export function rowsOf(call: ToolCall, result: EventOf<"tool"> | null, progress: HelperProgress | null, running: boolean, since = 0): Row[] {
  const detail = result && withLone(result.body.detail, result.body.text);
  const reports = helperReports(detail);
  // Closed by the server because the work was cut off, or never answered at all: whatever ran does not run any more.
  const interrupted = result ? reports.length === 0 && result.body.summary === "did not run" : !running;
  if (!progress && reports.length === 0 && !interrupted) return [];
  const traces = helperTraces(detail);
  return tasksOf(call).map((task) => {
    const live = result ? undefined : progress?.tasks.find((entry) => entry.id === task.id);
    const report = reports.find((entry) => entry.id === task.id) ?? null;
    const trace = traces.find((entry) => entry.id === task.id);
    const state = report?.state ?? live?.state ?? (interrupted ? "interrupted" : "waiting");
    const title = titleOf(task.task);
    return {
      ...task, title, name: task.id === loneTask ? title : task.id, state, report, startedMs: trace?.startedMs ?? live?.startedMs ?? null,
      ms: trace?.ms ?? (live ? live.ms + (isAtWork(live) ? since : 0) : null), now: live?.now ?? null, said: trace?.said ?? live?.said ?? "", steps: trace?.steps ?? [], earlier: trace?.earlier ?? 0,
    };
  });
}

/** "3 of 7 done, 2 at work". */
export function summaryOf(rows: readonly Row[]): string {
  const count = (...states: string[]): number => rows.filter((row) => states.includes(row.state)).length;
  const said = words.helpersNow;
  const [atWork, asking, notDone] = [count("running"), count("asking"), count("failed", "skipped", "stopped")];
  return [said.done(count("done"), rows.length), atWork > 0 && said.atWork(atWork), asking > 0 && said.asking(asking), notDone > 0 && said.notDone(notDone)].filter(Boolean).join(", ");
}

/** The others that were at work at some moment when this one was. */
export function besides(row: Row, rows: readonly Row[]): Row[] {
  const span = ({ startedMs, ms }: Row): [number, number] | null => (startedMs === null || ms === null ? null : [startedMs, startedMs + ms]);
  const own = span(row);
  return rows.filter((other) => {
    const its = other === row ? null : span(other);
    return own !== null && its !== null && its[0] < own[1] && own[0] < its[1];
  });
}

const list = new Intl.ListFormat("en");
export function namesOf(names: readonly string[]): string {
  return list.format(names.length > 4 ? [...names.slice(0, 3), words.others(names.length - 3)] : names);
}

function doing({ what, tool, about }: HelperActivity): string {
  const said = words.doing;
  const name = words.names[tool] ?? tool;
  if (what === "preparing") return said.next(name);
  if (what !== "tool") return said[what];
  return (about && said.tools[tool]?.(about)) || said.other(name, about);
}

/** What there is to say about a task in one line: what it waits for, what it does now, or how it ended. */
export function lineOf(row: Row, rows: readonly Row[]): string {
  if (row.state === "waiting") {
    const missing = row.needs.filter((id) => rows.find((other) => other.id === id)?.state !== "done");
    return missing.length > 0 ? words.waitsFor(namesOf(missing)) : words.waitsTurn;
  }
  if (row.state === "asking") return words.asksAbove;
  if (row.state === "running") return row.now ? doing(row.now) : words.doing.thinking;
  return row.said;
}

/** Which files a task may change. */
export function filesLine({ helper, files }: Pick<HandedOn, "helper" | "files">): string {
  const names = files.join(", ");
  if (helper === "builder" || helper === "joiner") return files.length > 0 ? words.taskFiles(names) : words.taskAnyFile;
  return files.length > 0 ? words.taskAbout(names) : words.taskNoFile;
}

/** A step and what came of it, without saying the same thing twice. */
export function stepLine({ about, summary }: Pick<HelperStep, "about" | "summary">): string {
  const short = summary.replace(/^read (?=\S)/, "");
  return !short || !about ? short || about : short.includes(about) ? short : `${about}, ${short}`;
}
