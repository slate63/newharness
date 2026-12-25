import type { Pull, Workspace } from "@newharness/protocol";
import { useEffect } from "react";
import { RequestError } from "../protocol-client.ts";
import { attempt, call } from "../state/calls.ts";
import { changes } from "../state/changes.ts";
import { conversations } from "../state/conversations.ts";
import { loadReviews, type Starting, starting, useReviewsOf } from "../state/reviews.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { ReviewLinks } from "./review-panel.tsx";

const words = strings.reviews;
/** Older ones stand with the workspace. */
const mostListed = 3;

/** What a review of this agent work begins with, or null where there is no workspace. */
export function reviewOf(conversationId: string, wish = ""): Starting | null {
  const conversation = conversations.get().byId[conversationId];
  if (conversation?.kind !== "agent" || !conversation.workspaceId) return null;
  return { workspaceId: conversation.workspaceId, conversationId, of: { kind: "changes", conversationId }, wish };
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

/** The same with a pull request. The conversation it was opened from, if there is one, says which model is asked. */
export function ReviewsOfPull({ pull: { id: pullId, workspaceId } }: { pull: Pull }) {
  const own = useReviewsOf(workspaceId).filter(({ of }) => of.kind === "pull" && of.pullId === pullId).slice(0, mostListed);
  useEffect(() => { void attempt(() => loadReviews(workspaceId), () => undefined); }, [workspaceId]);
  return (
    <>
      <div className="row-actions"><Button small needsServer icon="research" onClick={() => starting.set({ workspaceId, conversationId: null, of: { kind: "pull", pullId }, wish: "" })}>{words.action}</Button></div>
      <ReviewLinks lines={own} />
    </>
  );
}

/** In the git part of a workspace: a review of the branch it stands on, and all that are kept of this workspace. */
export function ReviewsOfWorkspace({ workspace: { id, git, busy } }: { workspace: Workspace }) {
  const all = useReviewsOf(id), here = git?.branch;
  useEffect(() => { void attempt(() => loadReviews(id), () => undefined); }, [id]);
  const choose = (): Promise<unknown> => attempt(async () => {
    const [{ defaultBranch }, { branches }] = await Promise.all([call("workspaces.gitFiles", { id }), call("workspaces.branches", { id })]);
    const names = branches.map(({ name }) => name).filter((name) => name !== here), usual = names.find((name) => name === defaultBranch) ?? names[0];
    if (usual === undefined) throw new RequestError("invalid", words.oneBranch);
    starting.set({ workspaceId: id, conversationId: null, of: { kind: "branch", base: usual }, bases: [usual, ...names.filter((name) => name !== usual)], wish: "" });
  });
  return (
    <>
      <div className="row-actions"><ActionButton small icon="research" blocked={busy ? strings.workspaces.gitBusy : null} action={choose}>{words.ofBranch}</ActionButton></div>
      <ReviewLinks lines={all} />
    </>
  );
}
