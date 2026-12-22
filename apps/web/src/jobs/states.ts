import type { Job, JobState } from "@newharness/protocol";
import type { StateShape } from "../ui/state-mark.tsx";

/** What can be done with a job, by state. The server refuses anything else. */
export type JobAction = "pause" | "resume" | "cancel" | "delete";
const actions: Record<JobState, JobAction[]> = {
  queued: ["pause", "cancel"], running: ["pause", "cancel"], waiting_approval: ["pause", "cancel"], waiting_answer: ["pause", "cancel"], waiting_device: ["pause", "cancel"],
  paused: ["resume", "cancel"], failed: ["resume", "delete"], finished: ["delete"], cancelled: ["delete"],
};
export const jobActions = (state: JobState): JobAction[] => actions[state];
export const jobShapes: Record<JobState, StateShape> = {
  queued: "off", running: "busy", waiting_approval: "waiting", waiting_answer: "waiting", waiting_device: "waiting", paused: "off", finished: "ready", failed: "failed", cancelled: "off",
};

export const needsPerson = (state: JobState): boolean => state === "waiting_approval" || state === "waiting_answer";
/** While a job may still go on, its conversation is written to by the job alone. */
export const isOpen = (state: JobState): boolean => !["finished", "failed", "cancelled"].includes(state);

export type JobGroup = { key: "waiting" | "running" | "queued" | "paused" | "ended"; list: Job[] };
const groupOf = (state: JobState): JobGroup["key"] => (needsPerson(state) ? "waiting" : state === "running" || state === "waiting_device" ? "running" : state === "queued" ? "queued" : state === "paused" ? "paused" : "ended");

/** Those that need somebody first; the queue in its order; the rest newest first. */
export function groupJobs(jobs: Job[]): JobGroup[] {
  const keys: JobGroup["key"][] = ["waiting", "running", "queued", "paused", "ended"];
  const order = (key: JobGroup["key"]) => (a: Job, b: Job): number => (key === "queued" ? (a.position ?? 0) - (b.position ?? 0) : (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt));
  return keys.map((key) => ({ key, list: jobs.filter((job) => groupOf(job.state) === key).sort(order(key)) })).filter((group) => group.list.length > 0);
}
