import type { Services } from "../server/services.ts";
import { compose } from "./compose.ts";
import { gather, planOf } from "./gather.ts";
import type { Steps } from "./run.ts";

/** What research does on this server, from the question to the report. `dropped` hears how many facts of a page were not proven by it. */
export const stepsFor = (services: Services, dropped?: (facts: number) => void): Steps => ({ plan: planOf, work: async (run) => compose(services, run, await gather(services, run, dropped)) });
