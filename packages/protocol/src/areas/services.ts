import { z } from "zod";
import { Connector } from "../entities.ts";
import { type AccessOf, id, method } from "../method.ts";

export const servicesMethods = {
  /** Ends a sign-in with the address the browser could not open: all of it, or what follows the question mark. It counts once, for the person who started, within 15 minutes. */
  "connectors.finishSignIn": method(z.object({ id, address: z.string().max(8000) }), Connector),
};
export const servicesAccess = { "connectors.finishSignIn": "browser" } as const satisfies AccessOf<typeof servicesMethods>;
export const servicesEvents = [] as const;
