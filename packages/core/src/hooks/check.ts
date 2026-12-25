import type { ConversationEvent } from "@newharness/protocol";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { modelName } from "../files/made.ts";
import { helperNames } from "../helpers/kinds.ts";
import { partsOf, runOneOf } from "../helpers/run-one.ts";
import { checkpointsOf, isUsable } from "../server/checkpoints.ts";
import type { Services } from "../server/services.ts";
import type { ToolContext } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import type { HeldHook } from "./store.ts";

const mostNamed = 50;
const mayChange = ["edit", "write", "run", "delegate"];

/** What changed since a message: its paths, or null when nothing did. Without a snapshot only the paths of `edit` and `write` are known. */
export async function changedSince(s: Services, space: UserSpace, conversationId: string, message: EventOf<"user">, path: readonly ConversationEvent[]): Promise<string[] | null> {
  const kept = space.storeFor(conversationId).db.get("SELECT snapshot FROM checkpoints WHERE event_id = ?", message.id);
  if (kept && isUsable(s, String(kept.snapshot))) {
    try {
      const changes = await checkpointsOf(s, space, conversationId)?.changes(String(kept.snapshot));
      if (changes) return changes.length ? changes.map((change) => change.path) : null;
    } catch (error) { s.config.log(`What changed could not be read for a check: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const done = path.slice(path.findIndex((event) => event.id === message.id) + 1).flatMap((event) => (event.kind === "tool" && event.body.ok && mayChange.includes(event.body.name) ? [event.body] : []));
  if (!done.length) return null;
  return [...new Set(done.flatMap(({ name, detail }) => { const { path: at } = (detail ?? {}) as { path?: unknown }; return (name === "edit" || name === "write") && typeof at === "string" ? [at.replace(/^\/workspace\//, "")] : []; }))];
}

/** Only at the front, or after the lines that the app itself puts before a report, because a report can quote anything. */
const verdict = /^[\s*_`#>]*RESULT:[\s*_`]*(passed|failed)\b/i;
export function passedIn(report: string): boolean {
  const said = verdict.exec(report) ?? verdict.exec(report.slice(report.indexOf("\n\n") + 1));
  return said?.[1]?.toLowerCase() === "passed";
}

export type Checked = { passed: boolean; report: string; private: string[] };
/** Has a helper look at what changed. It works beside the history: only its report comes back. */
export async function check(s: Services, space: UserSpace, conversation: StoredConversation, hook: HeldHook, paths: readonly string[], context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask">, signal: AbortSignal): Promise<Checked | { failed: string } | undefined> {
  if (hook.action.kind !== "helper") throw new Error("Not a check.");
  const { helper, task } = hook.action;
  const parts = partsOf(s);
  await parts?.prepare?.(space, conversation);
  const isKnown = (helperNames as readonly string[]).includes(helper);
  const own = isKnown ? undefined : parts?.own?.(space, conversation, helper);
  if (!isKnown && !own) return { failed: `there is no helper ${helper} here, or it is off` };
  const files = paths.length ? `\n\nFiles changed since the user's message:\n${paths.slice(0, mostNamed).map((path) => `- ${modelName(path)}`).join("\n")}${paths.length > mostNamed ? `\n- and ${paths.length - mostNamed} more` : ""}` : "";
  const outcome = await runOneOf(s)(space, context, {
    id: "check", kind: helper, ...(own ? { own } : {}), files: null, reports: true,
    text: `${task}${files}\n\nThe first line of your report must be "RESULT: passed" when nothing has to change, or "RESULT: failed". After "RESULT: failed" say what is wrong, where, and how you know.`,
  }, { signal, away: (wait) => wait() });
  if (outcome.state === "skipped" || outcome.state === "stopped") return undefined;
  return { passed: outcome.state === "done" && passedIn(outcome.text), report: outcome.text, private: (outcome.private ?? []).map(({ name }) => name) };
}
