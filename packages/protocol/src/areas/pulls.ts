import { z } from "zod";
import { FileChange, Workspace } from "../entities.ts";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** A saved account at a git host. Its token is never in here. */
export const GitHost = z.object({
  id, version: z.number().int(), kind: z.enum(["github", "gitlab", "forgejo", "gitea"]), /** The host's own, such as https://github.com. */ address: z.string(), userName: z.string(),
  /** What the token may do and what it lacks, in the host's own words. Both empty: the host does not say. */
  rights: z.array(z.string()), missing: z.array(z.string()), expiresAt: z.string().nullable(), /** Why the token cannot be used, or empty. */ problem: z.string(),
});
export type GitHost = z.infer<typeof GitHost>;

/** One check of the head commit. `log`: its log can be asked for by this id. */
export const PullCheck = z.object({ id: z.string(), name: z.string(), state: z.enum(["waiting", "running", "passed", "failed", "skipped"]), address: z.string(), log: z.boolean() });
export type PullCheck = z.infer<typeof PullCheck>;
/** `trusted`: the author may write to the repository. */
export const PullRemark = z.object({ id: z.string(), author: z.string(), trusted: z.boolean(), at: z.string(), text: z.string() });
export type PullRemark = z.infer<typeof PullRemark>;
export const PullThread = z.object({
  id: z.string(), /** Empty for the remarks on the whole. */ path: z.string(), line: z.number().int().nullable(), /** Null when the host does not say. */ resolved: z.boolean().nullable(), outdated: z.boolean(), comments: z.array(PullRemark),
});
export type PullThread = z.infer<typeof PullThread>;
/** What a host says of one pull request. */
export const PullFacts = z.object({
  number: z.number().int(), address: z.string(), title: z.string(), body: z.string(), author: z.string(),
  state: z.enum(["open", "merged", "closed"]), draft: z.boolean(), base: z.string(), head: z.string(), headCommit: z.string(), fromFork: z.boolean(),
  mergeable: z.enum(["yes", "no", "conflict", "unknown"]), /** Why it cannot be merged, as a sentence for the person, or empty. */ why: z.string(),
  checks: z.array(PullCheck).max(200), /** Some checks can be seen only on the host. */ checksPartial: z.boolean(), threads: z.array(PullThread).max(500),
});
export type PullFacts = z.infer<typeof PullFacts>;
/** New files with such a name may hold a key, so they leave the server only when somebody ticks them. */
export const mayHoldKey = (path: string): boolean => /(?:^|\/)(?:\.env|\.npmrc|\.netrc|id_rsa|id_ecdsa|id_ed25519)[^/]*$|\.(?:pem|key|p12|pfx)$/i.test(path);
/** A pull request as it was when the host was last asked. What stands hidden in a text of the host is shown as a mark. */
export const Pull = PullFacts.extend({
  id, version: z.number().int(), workspaceId: id, hostId: id, /** The chat or agent work it was opened from. */ conversationId: id.nullable(),
  /** The host has more remarks than are kept here. */ remarksCut: z.boolean(),
  watching: z.boolean(), fixing: z.object({ alone: z.boolean(), round: z.number().int(), ended: z.string() }).nullable(), checkedAt: z.string(),
});
export type Pull = z.infer<typeof Pull>;
const workflows = z.array(z.string().max(1000)).max(50).optional();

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
  /** As last seen; asks nobody. */
  "pulls.list": method(z.object({ workspaceId: id }), z.array(Pull)),
  "pulls.get": method(z.object({ id }), Pull),
  /** Asks the host: the 50 newest open ones of the repository, without their checks and remarks, or one with them. */
  "pulls.refresh": method(z.union([z.object({ workspaceId: id }), z.object({ id })]), z.array(Pull)),
  /** `more`: the host has more files than are given. */
  "pulls.changes": method(z.object({ id }), z.object({ files: z.array(FileChange), more: z.boolean() })),
  /** The end of a log. Null when it can be read only on the host. */
  "pulls.log": method(z.object({ id, checkId: z.string().max(200) }), z.object({ text: z.string().max(2_000_000).nullable() })),
  /** Moves the workspace to a branch `pull/<number>` with the newest commits of the pull request. One with commits of its own is refused. */
  "pulls.checkout": method(z.object({ id }), Workspace),
  /** Pushes the branch first if the host does not have it yet. An open pull request from this branch is taken instead of a second one. `workflows`: the files that run on the host, as they were shown. */
  "pulls.open": method(z.object({ workspaceId: id, conversationId: id.optional(), base: z.string().max(200), head: z.string().max(200), title: z.string().trim().min(1).max(300), body: z.string().max(60_000), draft: z.boolean(), workflows }), Pull),
  /** Commits exactly `paths` and pushes to the branch of the pull request. `paths` null: only what is committed already; `message` is then not used. */
  "pulls.push": method(z.object({ id, message: z.string().trim().max(5000), paths: z.array(z.string().max(1000)).min(1).max(5000).nullable(), workflows }), Pull),
  /** `threadId` null: a remark on the whole. */
  "pulls.reply": method(z.object({ id, threadId: z.string().max(200).nullable(), text: z.string().trim().min(1).max(20_000) }), Pull),
  /** Whether the server asks the host again and again, and tells the person what is new. It ends when the pull request is merged or closed, and after 14 days without change. */
  /** `fixAlone` needs the password: from then on failed checks are worked on and the changes pushed to this branch without asking. Left out, that stays as it is. */
  "pulls.watch": method(z.object({ id, on: z.boolean(), fixAlone: z.boolean().optional() }), Pull),
  /** Gives failed checks with their logs, or remarks, to agent work in the workspace. Nothing is committed. */
  "pulls.fix": method(z.object({ id, checkIds: z.array(z.string().max(200)).max(5), commentIds: z.array(z.string().max(200)).max(50) }), z.object({ conversationId: id })),
  /** Merges only while `headCommit` is still the newest commit. */
  "pulls.merge": method(z.object({ id, headCommit: z.string().max(64), method: z.enum(["merge", "squash", "rebase"]) }), Pull),
};
export const pullsAccess = {
  "gitHosts.list": "read", "gitHosts.save": "browser", "gitHosts.remove": "browser", "gitHosts.test": "browser",
  "workspaces.gitFiles": "read", "workspaces.suggestCommit": "change", "workspaces.commit": "change",
  "pulls.list": "read", "pulls.get": "read", "pulls.refresh": "change", "pulls.changes": "change", "pulls.log": "change", "pulls.checkout": "change",
  "pulls.open": "browser", "pulls.push": "browser", "pulls.reply": "browser", "pulls.watch": "browser", "pulls.fix": "browser", "pulls.merge": "browser",
} as const satisfies AccessOf<typeof pullsMethods>;
export const pullsEvents = [z.object({ type: z.literal("pull.changed"), pull: Pull }), z.object({ type: z.literal("gitHosts.changed") })] as const;
