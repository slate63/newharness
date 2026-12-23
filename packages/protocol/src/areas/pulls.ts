import { z } from "zod";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** A saved account at a git host. Its token is never in here. */
export const GitHost = z.object({
  id, version: z.number().int(), kind: z.enum(["github", "gitlab", "forgejo", "gitea"]), /** The host's own, such as https://github.com. */ address: z.string(), userName: z.string(),
  /** What the token may do and what it lacks, in the host's own words. Both empty: the host does not say. */
  rights: z.array(z.string()), missing: z.array(z.string()), expiresAt: z.string().nullable(), /** Why the token cannot be used, or empty. */ problem: z.string(),
});
export type GitHost = z.infer<typeof GitHost>;

export const pullsMethods = {
  "gitHosts.list": method(none, z.array(GitHost)),
  /** The host is asked first, and nothing is saved when it refuses the token. Without a token the saved one stays, but only for the same address. */
  "gitHosts.save": method(z.object({ id: id.optional(), address: z.string().max(300), token: z.string().max(1000).optional() }), GitHost),
  "gitHosts.remove": method(z.object({ id }), done),
  /** Asks the host again what the token may do. */
  "gitHosts.test": method(z.object({ id }), GitHost),
};
export const pullsAccess = { "gitHosts.list": "read", "gitHosts.save": "browser", "gitHosts.remove": "browser", "gitHosts.test": "browser" } as const satisfies AccessOf<typeof pullsMethods>;
export const pullsEvents = [z.object({ type: z.literal("gitHosts.changed") })] as const;
