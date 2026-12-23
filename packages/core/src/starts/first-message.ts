import type { ConversationEvent } from "@newharness/protocol";
import { asSource } from "../conversation/source.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { tokensFor } from "../conversation/tokens.ts";
import { holdsWebText, markWebText } from "../conversation/web-text.ts";
import { privateSources } from "../permissions/private-material.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { startsOf } from "./starts.ts";

/** Labels of what is added to the first message of a run. The task itself stays the person's words, to the letter, because it is known by them where it came from. */
const last = "last-run", lastPrivate = "last-run-private", nothing = "say-nothing";
const mostTokens = 1000;

/** Adds the answer of the last run and how to say that there is nothing, as the start asks for. */
export function addToFirst(services: Services, space: UserSpace, conversation: StoredConversation, event: EventOf<"user">, append: (notice: EventOf<"notice">["body"]) => ConversationEvent): void {
  const { id } = conversation;
  if (conversation.incognito || space.storeFor(id).path(id).find((each) => each.kind === "user")?.id !== event.id) return;
  const startId = services.jobs.forConversation(space, id)?.scheduleId;
  const start = startId ? startsOf(services).list(space).find((each) => each.id === startId) : undefined;
  if (!start) return;
  const before = start.withLast ? startsOf(services).lastFinished(space, start.id, id) : undefined;
  if (before?.answer.trim()) {
    const most = Math.floor(mostTokens / (tokensFor(100_000, conversation.model.model) / 100_000));
    const answer = before.answer.slice(0, most).replace(/[\uD800-\uDBFF]$/, "");
    // What that run had read is in its answer, so what holds for it holds here.
    if (holdsWebText(space, before.conversationId)) markWebText(services, space, id);
    const own = { ...(conversation.workspaceId === null ? {} : { workspaceId: conversation.workspaceId }), ...(conversation.projectId === null ? {} : { projectId: conversation.projectId }) };
    const isPrivate = privateSources(services, space, before.conversationId, own).length > 0;
    append({ label: isPrivate ? lastPrivate : last, text: `This task has run before. The answer of the last run:\n${asSource("Last run", answer)}` });
  }
  if (start.tellMe === "when-something") append({ label: nothing, text: "If there is nothing worth telling, answer with the single word NOTHING." });
}

const labels = (space: UserSpace, id: string): string[] => space.storeFor(id).path(id).flatMap((event) => (event.kind === "notice" ? [event.body.label] : []));
export const holdsLastRun = (space: UserSpace, id: string): boolean => labels(space, id).some((label) => label === last || label === lastPrivate);
export const privateLastRun = (space: UserSpace, id: string): string[] => (labels(space, id).includes(lastPrivate) ? ["the answer of the last run"] : []);
