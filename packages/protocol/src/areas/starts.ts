import { z } from "zod";
import { JobLimits, ModelRef, PermissionMode } from "../entities.ts";
import { type AccessOf, done, id, method, none } from "../method.ts";

const time = z.string();
const minutes = (least: number) => z.number().int().min(least).max(10_080);

/** What makes work start. This server can do `repeat`, `once`, `address`, `feed` and `files` so far and refuses to save the others. */
export const StartWhen = z.discriminatedUnion("kind", [
  /** Five cron fields: minute hour day month weekday, in `timeZone`. */
  z.object({ kind: z.literal("repeat"), cron: z.string().max(100), timeZone: z.string().max(100) }),
  z.object({ kind: z.literal("once"), at: time }),
  z.object({ kind: z.literal("address"), check: z.enum(["secret", "github", "gitlab", "forgejo", "standard"]), perHour: z.number().int().min(1).max(60) }),
  z.object({ kind: z.literal("feed"), url: z.string().max(2000), everyMinutes: minutes(15) }),
  z.object({ kind: z.literal("git"), repository: z.string().max(500), what: z.array(z.enum(["commits", "pull-requests", "issues", "releases", "failed-runs"])).min(1), branch: z.string().max(200).nullable(), everyMinutes: minutes(5) }),
  z.object({ kind: z.literal("mail"), accountId: id, folder: z.string().max(300), from: z.string().max(300).nullable(), subject: z.string().max(300).nullable(), everyMinutes: minutes(5) }),
  z.object({ kind: z.literal("files"), workspaceId: id, pattern: z.string().max(300), settleSeconds: z.number().int().min(5).max(3600) }),
]);
export type StartWhen = z.infer<typeof StartWhen>;
/** What is started. `tell` uses no model: the person is told, and that is all. `research` cannot be saved on this server yet. */
export const StartDoes = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent"), workspaceId: id, /** In a copy of the workspace; not possible yet. */ ownCopy: z.boolean(), mode: PermissionMode, limits: JobLimits,
    /** It may use the web, and searches there without asking. */ web: z.boolean(),
    /** Its commands may reach the hosts the workspace allows. With `false` they reach none. */ hosts: z.boolean(),
  }),
  z.object({ kind: z.literal("chat"), projectId: id.nullable(), web: z.boolean() }),
  z.object({ kind: z.literal("research"), size: z.enum(["short", "standard", "thorough"]), projectId: id.nullable(), useProject: z.boolean() }),
  z.object({ kind: z.literal("tell") }),
]);
export type StartDoes = z.infer<typeof StartDoes>;
export const StartDraft = z.object({
  name: z.string().min(1).max(120), enabled: z.boolean(), when: StartWhen, does: StartDoes,
  /** Empty only for `tell`. */
  prompt: z.string().max(100_000), model: ModelRef.nullable(),
  /** `after`: one run, and only one, waits until the last has ended. */
  ifStillGoing: z.enum(["skip", "after"]),
  /** The model is given the answer of the last run that finished. */
  withLast: z.boolean(),
  /** `never` still tells of a run that failed. */
  tellMe: z.enum(["always", "when-something", "never"]),
  /** What happens to a question while nobody is there: it waits for the person, or is answered with no at once. Once they write there, they are asked. */
  whenAsked: z.enum(["wait", "refuse"]),
  /** Full names of MCP tools that run without asking, until a page of the web, something private or another message comes in. */
  tools: z.array(z.string().max(200)).max(50),
});
export type StartDraft = z.infer<typeof StartDraft>;
export const StartRun = z.object({
  id, startId: id, at: time,
  /** `waiting`: it begins once the last run has ended. `nothing`: it ran and found nothing worth telling. */
  state: z.enum(["started", "waiting", "finished", "skipped", "refused", "nothing", "missed", "failed"]),
  reason: z.string(), conversationId: id.nullable(), jobId: id.nullable(),
  /** The beginning of what started it, when something from outside did. Kept for 30 days. */
  content: z.string().nullable(),
});
export type StartRun = z.infer<typeof StartRun>;
/** Work that starts by itself. `problem` says why the server switched it off, or why it cannot look at what it watches now, or is empty. */
export const Start = StartDraft.extend({ id, version: z.number(), nextRunAt: time.nullable(), last: StartRun.nullable(), address: z.string().nullable(), problem: z.string() });
export type Start = z.infer<typeof Start>;

export const startsMethods = {
  /** Lets work go on that was paused after a number of steps. For a job it is the same as resuming it. */
  "conversations.goOn": method(z.object({ id }), done),
  /** Everything that starts by itself, the person's schedules among it. */
  "starts.list": method(none, z.array(Start)),
  /** The last runs, the newest first. */
  "starts.history": method(z.object({ id }), z.array(StartRun)),
  /** The password is needed for auto-run, and for tools that run without asking. */
  "starts.save": method(z.object({ id: id.optional(), start: StartDraft }), Start),
  "starts.delete": method(z.object({ id }), done),
  /** Begins at once, also while the last run still goes. */
  "starts.runNow": method(z.object({ id }), StartRun),

  /** For a start of the kind `address`. The secret is shown this once, and the one before it stops working. `home`: only programs in the same network can call it. */
  "starts.newSecret": method(z.object({ id }), z.object({ address: z.string(), secret: z.string(), reach: z.enum(["home", "public"]) })),
};
export const startsAccess = {
  "conversations.goOn": "change", "starts.list": "read", "starts.history": "read", "starts.save": "change", "starts.delete": "change", "starts.runNow": "change",
  "starts.newSecret": "browser",
} as const satisfies AccessOf<typeof startsMethods>;
export const startsEvents = [
  /** One was changed, or a run of it began or ended. */
  z.object({ type: z.literal("starts.changed") }),
] as const;
