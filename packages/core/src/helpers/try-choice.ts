import type { ParsedParams, Result, User } from "@newharness/protocol";
import { parseArguments } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import { webAtFirst } from "../online/switch.ts";
import { hintsFor, modelForNew } from "../server/conversation-handlers.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { helperKinds } from "./kinds.ts";
import { helpersOf } from "./own.ts";

/** A model on a slow computer may think for minutes, and others may be before this in its queue. */
const longest = 600_000;

/** The helpers that a call of `delegate` names. A call with a mistake in it counts, because the model is told of that and puts it right. */
function namesIn(text: string): string[] {
  const { tasks, task } = parseArguments(text)?.value ?? {};
  if (Array.isArray(tasks) && tasks.length) return tasks.flatMap((each: { helper?: unknown } | null) => (typeof each?.helper === "string" ? [each.helper] : []));
  return typeof task === "string" && task.trim() ? ["builder"] : [];
}

/** Asks the model once what it would do with a first message in agent work, with all that such work begins with. */
export async function tryChoice(s: Services, user: User, space: UserSpace, { text, projectId = null, workspaceId = null }: ParsedParams<"helpers.tryChoice">): Promise<Result<"helpers.tryChoice">> {
  if (projectId) s.projects.get(space, projectId);
  if (workspaceId) s.workspaceManager.folder(space, workspaceId);
  const model = modelForNew(s, user, space);
  if ((await s.connections.resolve(space.id, model)).info.tools === false) throw new UserError("unavailable", "This model cannot call tools, so it cannot choose a helper.");
  const effort = space.settings().newChat.effort ?? "medium";
  const begun = { kind: "agent", pinned: false, incognito: false, projectId, workspaceId, model, window: "agent", effort, mode: "ask", instructions: "", ...webAtFirst(s, space, false) } as const;
  return space.tryConversation(begun, async (conversation) => {
    const { content, toolCalls } = await s.engine.firstReply(space, conversation, text, await hintsFor(s, space, conversation, text), AbortSignal.timeout(longest));
    await helpersOf(s).prepare(space, conversation);
    const own = helpersOf(s).usable(space, conversation).map(({ name }) => name);
    const named = toolCalls.filter((call) => call.function.name === "delegate").flatMap((call) => namesIn(call.function.arguments));
    // With several at work, whoever asks wants to know of the one they described.
    const helper = named.find((name) => own.includes(name)) ?? named.find((name) => Object.hasOwn(helperKinds, name)) ?? null;
    return { helper, said: content.trim() };
  });
}
