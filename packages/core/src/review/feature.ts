import type { FeatureModule } from "../feature.ts";
import { reviewHandlers } from "./handlers.ts";
import { reviews } from "./reviews.ts";

export const reviewFeature: FeatureModule = {
  name: "review",
  create: (services) => {
    const kept = reviews(services);
    return {
      handlers: reviewHandlers(kept),
      start: () => { kept.begin(); },
      upkeep: () => { for (const { id } of services.accounts.users()) kept.forgetOld(services.spaces.get(id)); },
      remove: (userId) => { kept.leave(userId); },
      close: () => { kept.close(); },
    };
  },
};
