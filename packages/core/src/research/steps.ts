import type { Services } from "../server/services.ts";
import { compose } from "./compose.ts";
import { gather, planOf } from "./gather.ts";
import type { Steps } from "./run.ts";

/** What research does on this server, from the question to the report. */
export const stepsFor = (services: Services): Steps => ({ plan: planOf, work: async (run) => compose(services, run, await gather(services, run)) });
