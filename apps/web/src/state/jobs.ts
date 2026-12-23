import type { Job } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export const jobs = createStore<{ list: Job[] | null }>({ list: null });
onLeft(() => jobs.set({ list: null }));

export const loadJobs = async (): Promise<void> => jobs.set({ list: await call("jobs.list", {}) });

export function putJob(job: Job): void {
  jobs.set((state) => {
    const known = state.list ?? [];
    return { list: known.some((each) => each.id === job.id) ? known.map((each) => (each.id === job.id ? job : each)) : [job, ...known] };
  });
}
export const dropJob = (id: string): void => jobs.set(({ list }) => ({ list: list?.filter((job) => job.id !== id) ?? null }));

/** Runs a request whose answer is the changed job. A problem becomes a message. */
export const changeJob = (request: Promise<Job>): Promise<boolean | undefined> => attempt(async () => { putJob(await request); return true; });
export const moveJob = (id: string, position: number): Promise<void | undefined> => attempt(async () => { jobs.set({ list: await call("jobs.move", { id, position }) }); });

export const useJob = (id: string | null): Job | null => useStore(jobs, ({ list }) => list?.find((job) => job.id === id) ?? null);

onPushed((event) => {
  if (event.type === "job.changed") putJob(event.job);
  if (event.type === "job.deleted") dropJob(event.id);
});
