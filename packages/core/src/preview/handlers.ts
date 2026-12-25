import { notFound, UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import { notReady, previews, previewsReady } from "./previews.ts";

export const previewsHandlers: Handlers = {
  "previews.open": {
    run: async ({ workspaceId, conversationId, file }, caller, s) => {
      // Asked first, so that a workspace of somebody else is not there, whatever else holds.
      if (!s.workspaceManager.has(caller.space, workspaceId)) throw notFound("workspace");
      if (!previewsReady) throw new UserError("unavailable", notReady);
      // The preview of a program on a port is not built here: nothing with such a handle exists yet.
      if (file === undefined) throw notFound("preview");
      return previews(s).open(caller, { workspaceId, conversationId, file });
    },
  },
  "previews.list": { run: ({ workspaceId }, caller, s) => previews(s).list(caller, workspaceId) },
  "previews.renew": { run: ({ id }, caller, s) => previews(s).renew(caller, id) },
  "previews.report": { run: ({ id, entries, text }, caller, s) => { previews(s).report(caller, id, entries, text); return {}; } },
  "previews.close": { run: ({ id }, caller, s) => { previews(s).close(caller, id); return {}; } },
};
