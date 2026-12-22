import { needsPerson } from "../jobs/states.ts";
import { jobs } from "./jobs.ts";
import { memory } from "./memory.ts";
import { useStore } from "./store.ts";

/** What waits for this person: jobs that need an answer, and memories the assistant would like to keep. */
export function useWaiting(): { jobs: number; memory: number } {
  return {
    jobs: useStore(jobs, (state) => state.list?.filter((job) => needsPerson(job.state)).length ?? 0),
    memory: useStore(memory, (state) => state.proposals.length),
  };
}
