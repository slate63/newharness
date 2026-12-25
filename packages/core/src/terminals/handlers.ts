import type { Handlers } from "../server/services.ts";
import { terminals } from "./terminals.ts";

export const terminalsHandlers: Handlers = {
  "terminals.list": { run: ({ workspaceId }, { space }, s) => terminals(s).list(space, workspaceId) },
  "terminals.open": { run: ({ workspaceId, cols, rows }, { space }, s) => terminals(s).open(space, workspaceId, cols, rows) },
  "terminals.attach": { run: ({ id, afterSeq }, { space, open }, s) => terminals(s).attach(space, open, id, afterSeq) },
  "terminals.detach": { run: ({ id }, { space, open }, s) => { terminals(s).detach(space, open, id); return {}; } },
  "terminals.input": { run: ({ id, text }, { space }, s) => { terminals(s).input(space, id, text); return {}; } },
  "terminals.resize": { run: ({ id, cols, rows }, { space }, s) => { terminals(s).resize(space, id, cols, rows); return {}; } },
  "terminals.seen": { run: ({ id, seq }, { space }, s) => { terminals(s).seen(space, id, seq); return {}; } },
  "terminals.close": { run: async ({ id }, { space }, s) => { await terminals(s).close(space, id); return {}; } },
};
