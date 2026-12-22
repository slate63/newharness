import type { Handlers } from "./services.ts";

/** Only for someone signed in in a browser: `methodAccess` keeps every key away from these. */
export const apiKeyHandlers: Handlers = {
  "apiKeys.list": { run: (_p, { user }, s) => s.accounts.keys.list(user.id) },
  "apiKeys.create": {
    sensitive: true,
    run: (input, { user }, s) => { const made = s.accounts.keys.create(user.id, input); s.accounts.audit(user.username, "made an API key", `${made.start}, ${made.access === "read" ? "reading only" : "reading and changing"}`); return made; },
  },
  "apiKeys.remove": { run: ({ id }, { user }, s) => { const { start } = s.accounts.keys.remove(user.id, id); s.accounts.audit(user.username, "removed an API key", start); return {}; } },
};
