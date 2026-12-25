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
  /** What a commit and a push would hold. `workflows`: files in commits that are not pushed yet, which run on the host with the repository's secrets. */
  "workspaces.gitFiles": method(z.object({ id }), z.object({
    changed: z.array(z.object({ path: z.string(), state: z.enum(["new", "changed", "deleted"]) })).max(5000), unpushed: z.number().int(), workflows: z.array(z.string()).max(50),
    /** Null when it is not known here. */
    defaultBranch: z.string().nullable(),
  })),
  /** A message for these files, written by a model. Empty when none answers in time. `paths` null: everything that changed. */
  "workspaces.suggestCommit": method(z.object({ id, paths: z.array(z.string().max(1000)).max(5000).nullable() }), z.object({ message: z.string() })),
  /** `paths` null: everything that changed. A name and address that are given are kept for the next time. */
  "workspaces.commit": method(z.object({ id, message: z.string().trim().min(1).max(5000), paths: z.array(z.string().max(1000)).max(5000).nullable(), name: z.string().max(200).optional(), email: z.string().max(200).optional() }), z.object({ commit: z.string() })),
};
export const pullsAccess = {
  "gitHosts.list": "read", "gitHosts.save": "browser", "gitHosts.remove": "browser", "gitHosts.test": "browser",
  "workspaces.gitFiles": "read", "workspaces.suggestCommit": "change", "workspaces.commit": "change",
} as const satisfies AccessOf<typeof pullsMethods>;
export const pullsEvents = [z.object({ type: z.literal("gitHosts.changed") })] as const;
