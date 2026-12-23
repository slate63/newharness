import type { Handlers } from "../server/services.ts";
import { researchOf, startResearch } from "./research.ts";

export const researchHandlers: Handlers = {
  "research.start": { run: (input, { space }, s) => startResearch(s, space, input) },
  "research.answer": { run: ({ id, plan }, { space }, s) => researchOf(s).answer(space, id, plan) },
  "research.pause": { run: ({ id }, { space }, s) => researchOf(s).pause(space, id) },
  "research.resume": { run: ({ id }, { space }, s) => researchOf(s).resume(space, id) },
  "research.finishNow": { run: ({ id }, { space }, s) => researchOf(s).finishNow(space, id) },
  "research.cancel": { run: ({ id }, { space }, s) => researchOf(s).cancel(space, id) },
  "research.list": { run: (_p, { space }, s) => researchOf(s).list(space) },
  "research.get": { run: ({ id }, { space }, s) => researchOf(s).get(space, id) },
};
