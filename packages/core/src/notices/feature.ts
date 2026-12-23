import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";

const handlers: Handlers = {
  "presence.set": {
    run: ({ looking, conversationId }, { space, open }, s) => {
      if (conversationId !== null && !space.has(conversationId)) s.bus.looks(open, looking, null);
      // Refuses one that is not the caller's, or that was deleted while the page showed it.
      if (conversationId !== null) space.conversation(conversationId);
      s.bus.looks(open, looking, conversationId);
      if (looking && conversationId !== null) s.engine.notices.looked(space, conversationId);
      return {};
    },
  },
};

export const noticesFeature: FeatureModule = {
  name: "notices",
  create: (services) => {
    const { notices } = services.engine;
    notices.connect(services);
    return { handlers, close: () => { notices.close(); } };
  },
};
