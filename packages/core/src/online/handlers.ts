import type { Handlers } from "../server/services.ts";
import { webOf } from "./web.ts";

export const webHandlers: Handlers = {
  "web.status": { run: (_p, { user }, s) => webOf(s).status(user.id) },
  "web.settings": { administrator: true, run: (_p, _c, s) => webOf(s).described() },
  "web.saveSettings": {
    administrator: true, sensitive: true,
    run: async (change, { user }, s) => {
      const web = webOf(s);
      await web.save(user.username, change);
      s.bus.toEveryone({ type: "web.changed" });
      return web.described();
    },
  },
  "web.test": { administrator: true, run: (_p, { user }, s) => webOf(s).test(user.id) },
  "web.pages": { run: ({ conversationId }, { space }, s) => webOf(s).pages.list(space, conversationId) },
  "web.pageText": { run: ({ conversationId, number }, { space }, s) => webOf(s).pages.text(space, conversationId, number) },
};
