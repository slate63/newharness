import { maySignIn } from "../server/connector-handlers.ts";
import type { Handlers } from "../server/services.ts";
import { addService, servicesFor, startNextcloud } from "./add-service.ts";
import { readReturn } from "./sign-in.ts";

export const serviceHandlers: Handlers = {
  "connectors.history": { run: ({ id, before, limit }, { user }, s) => s.connectors.history(user.id, id, before, limit) },
  "connectors.setPictures": { run: ({ id, pictures }, { user }, s) => s.connectors.setPictures(user.id, id, pictures) },
  "connectors.finishSignIn": { run: ({ id, address }, caller, s) => { maySignIn(s, caller, id); return s.connectors.finishSignIn(caller.user.id, readReturn(address), id); } },
  "connectors.services": { run: (_p, caller, s) => servicesFor(s, caller) },
  "connectors.addService": { sensitive: true, run: (input, caller, s) => addService(s, caller, input) },
  "connectors.nextcloudStart": { sensitive: true, run: (input, caller, s) => startNextcloud(s, caller, input) },
};
