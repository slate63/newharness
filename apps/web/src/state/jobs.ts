import type { Job, Schedule } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export const jobs = createStore<{ list: Job[] | null; schedules: Schedule[] | null }>({ list: null, schedules: null });
onLeft(() => jobs.set({ list: null, schedules: null }));

const loadSchedules = async (): Promise<void> => {
  const schedules = await call("schedules.list", {});
  jobs.set((state) => ({ ...state, schedules }));
};
export async function loadJobs(): Promise<void> {
  const list = await call("jobs.list", {});
  jobs.set((state) => ({ ...state, list }));
  await loadSchedules();
}

export function putJob(job: Job): void {
  jobs.set((state) => {
    const known = state.list ?? [];
    return { ...state, list: known.some((each) => each.id === job.id) ? known.map((each) => (each.id === job.id ? job : each)) : [job, ...known] };
  });
}
export const dropJob = (id: string): void => jobs.set((state) => ({ ...state, list: state.list?.filter((job) => job.id !== id) ?? null }));

export function putSchedule(schedule: Schedule): void {
  jobs.set((state) => {
    const known = state.schedules ?? [];
    return { ...state, schedules: known.some((each) => each.id === schedule.id) ? known.map((each) => (each.id === schedule.id ? schedule : each)) : [...known, schedule] };
  });
}
/** Runs a request whose answer is the changed job. A problem becomes a message. */
export const changeJob = (request: Promise<Job>): Promise<boolean | undefined> => attempt(async () => { putJob(await request); return true; });
export const moveJob = (id: string, position: number): Promise<void | undefined> => attempt(async () => { const list = await call("jobs.move", { id, position }); jobs.set((state) => ({ ...state, list })); });

export const useJob = (id: string | null): Job | null => useStore(jobs, ({ list }) => list?.find((job) => job.id === id) ?? null);

onPushed((event) => {
  if (event.type === "job.changed") putJob(event.job);
  if (event.type === "job.deleted") dropJob(event.id);
  if (event.type === "schedules.changed") void attempt(loadSchedules);
});
