import { z } from "zod";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** A computer that somebody added to this server, for work the server cannot do itself. */
export const Device = z.object({
  id, name: z.string(), kind: z.enum(["desktop", "runner"]), platform: z.string(), appVersion: z.string(),
  /** Six words that stand for its key. The computer shows the same ones. */ keyWords: z.string(),
  online: z.boolean(), lastSeenAt: z.string(), createdAt: z.string(),
  /** Everyone who has an account here may use it. */ shared: z.boolean(), mine: z.boolean(),
  abilities: z.array(z.enum(["commands", "programs", "browse"])), /** Why it cannot be used although it is there. Empty without a problem. */ problem: z.string(),
});
export type Device = z.infer<typeof Device>;

export const devicesMethods = {
  /** The person's own, and those that are open to everyone here. */
  "devices.list": method(none, z.array(Device)),
  /** What to run on the other computer. `text` in it is good for one computer, once, and only while the session that asked for it lasts. `address` is where that computer will look for this server. */
  "devices.pair": method(z.object({ kind: z.enum(["runner"]) }), z.object({ text: z.string(), command: z.string(), address: z.string(), expiresAt: z.string() })),
  /** Only one's own. Opening it to everyone here is for administrators. */
  "devices.update": method(z.object({ id, name: z.string().trim().min(1).max(60).optional(), shared: z.boolean().optional() }), Device),
  "devices.remove": method(z.object({ id }), done),
};
export const devicesAccess = {
  "devices.list": "read", "devices.pair": "browser", "devices.update": "browser", "devices.remove": "browser",
} as const satisfies AccessOf<typeof devicesMethods>;
export const devicesEvents = [z.object({ type: z.literal("devices.changed") })] as const;
