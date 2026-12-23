import type { FeatureModule } from "../feature.ts";
import { webOf } from "../online/web.ts";
import { researchHandlers } from "./handlers.ts";
import { provideResearch } from "./research.ts";
import { stepsFor } from "./steps.ts";

export const researchFeature: FeatureModule = {
  name: "research",
  create: (services) => {
    const research = provideResearch(services);
    research.steps = stepsFor(services);
    return {
      handlers: researchHandlers,
      hooks: {
        recorded: (space, id, event) => { if (event.kind === "user" || event.kind === "assistant" || event.kind === "tool") research.heard(space, id); },
        // The end of a job can make room for research.
        settled: () => { research.next(); },
      },
      outsideText: (space, id) => space.storeFor(id).path(id).some((event) => event.kind === "notice" && event.body.label.startsWith("research:")),
      start: () => {
        // It is offered only when this server can do it, and when something protects what it reads.
        if (research.steps && webOf(services).guard) services.features.add("research");
        research.begin();
      },
      remove: (userId) => research.leave(userId),
      close: () => research.close(),
    };
  },
};
