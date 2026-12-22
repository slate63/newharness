import { maySignIn } from "../server/connector-handlers.ts";
import type { Handlers } from "../server/services.ts";
import { readReturn } from "./sign-in.ts";

export const serviceHandlers: Handlers = {
  "connectors.finishSignIn": { run: ({ id, address }, caller, s) => { maySignIn(s, caller, id); return s.connectors.finishSignIn(caller.user.id, readReturn(address), id); } },
};
