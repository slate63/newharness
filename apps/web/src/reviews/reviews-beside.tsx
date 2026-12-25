import { useEffect } from "react";
import { attempt } from "../state/calls.ts";
import { changes } from "../state/changes.ts";
import { conversations } from "../state/conversations.ts";
import { loadReviews, type Starting, starting, useReviewsOf } from "../state/reviews.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ReviewLinks } from "./review-panel.tsx";

const words = strings.reviews;
/** Older ones stand with the workspace. */
const mostListed = 3;

/** What a review of this agent work begins with, or null where there is no workspace. */
export function reviewOf(conversationId: string, wish = ""): Starting | null {
  const conversation = conversations.get().byId[conversationId], { conversationId: known, overview } = changes.get();
  if (conversation?.kind !== "agent" || !conversation.workspaceId) return null;
  const files = known === conversationId ? (overview?.changes ?? []).map(({ path, added, removed }) => ({ path, lines: added + removed })) : [];
  return { workspaceId: conversation.workspaceId, conversationId, of: { kind: "changes", conversationId }, files, wish };
}

/** In the changes of agent work: the way to a review, and the last ones of this conversation. */
export function ReviewsBeside({ conversationId }: { conversationId: string }) {
  const conversation = useStore(conversations, ({ byId }) => byId[conversationId]), workspaceId = conversation?.workspaceId ?? null;
  const hasChanges = useStore(changes, (state) => state.conversationId === conversationId && (state.overview?.changes.length ?? 0) > 0);
  const own = useReviewsOf(workspaceId ?? "").filter((line) => line.conversationId === conversationId).slice(0, mostListed);
  useEffect(() => { if (workspaceId !== null) void attempt(() => loadReviews(workspaceId), () => undefined); }, [workspaceId]);
  if (workspaceId === null || (!hasChanges && !own.length)) return null;
  return (
    <>
      <div className="row-actions"><Button small needsServer icon="research" blocked={conversation?.incognito ? words.incognito : hasChanges ? null : words.nothingChanged} onClick={() => starting.set(reviewOf(conversationId))}>{words.action}</Button></div>
      <ReviewLinks lines={own} />
    </>
  );
}
