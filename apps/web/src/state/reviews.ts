import type { Finding, Review, ReviewSubject } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { go, route } from "./route.ts";
import { isNarrow } from "../ui/narrow.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { closePanel, showPanel } from "./view.ts";

/** A review as a list shows it. */
export type ReviewLine = Omit<Review, "findings">;
/** What the server says of reviews: those that were opened whole, the lines of the lists, and the one that is shown beside a conversation. */
type ReviewsState = { byId: Record<string, Review>; lines: Record<string, ReviewLine>; beside: string | null };
const empty: ReviewsState = { byId: {}, lines: {}, beside: null };
export const reviews = createStore<ReviewsState>(empty);
onLeft(() => { reviews.set(empty); starting.set(null); });

/** An answer that comes late does not replace a newer one. What is out of date in a finding can change without a new version. */
export function putReview(review: Review): void {
  const { findings: _findings, ...line } = review;
  reviews.set((state) => ((state.byId[review.id]?.version ?? 0) > review.version ? state : { ...state, byId: { ...state.byId, [review.id]: review }, lines: { ...state.lines, [review.id]: line } }));
}
export const lookAtReview = async (id: string): Promise<void> => putReview(await call("reviews.get", { id }));
export const loadReviews = async (workspaceId: string): Promise<void> => {
  const list = await call("reviews.list", { workspaceId });
  reviews.set((state) => ({ ...state, lines: { ...Object.fromEntries(Object.entries(state.lines).filter(([, line]) => line.workspaceId !== workspaceId)), ...Object.fromEntries(list.map((line) => [line.id, line])) } }));
};

/** The findings of one that is open are asked for again, one request at a time however fast it goes on. */
const asking = new Map<string, { again: boolean }>();
async function follow(id: string): Promise<void> {
  const before = asking.get(id);
  if (before) { before.again = true; return; }
  const turn = { again: false };
  asking.set(id, turn);
  try {
    do { turn.again = false; await lookAtReview(id); } while (turn.again);
  } catch { /* It is asked again with the next step, or when it is opened. */ } finally { asking.delete(id); }
}
onPushed((event) => {
  if (event.type !== "review.changed") return;
  const { id, state, done, total } = event, { byId, lines } = reviews.get(), line = lines[id];
  if (line) reviews.set((all) => ({ ...all, lines: { ...all.lines, [id]: { ...line, state, done, total } } }));
  if (byId[id]) void follow(id);
});

export const useReview = (id: string | null): Review | null => useStore(reviews, ({ byId }) => (id === null ? null : (byId[id] ?? null)));
/** The newest first. */
export function useReviewsOf(workspaceId: string): ReviewLine[] {
  const lines = useStore(reviews, (state) => state.lines);
  return Object.values(lines).filter((line) => line.workspaceId === workspaceId).toSorted((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

const isBeside = (workspaceId: string): boolean => {
  const here = route.get();
  return here.screen === "conversation" && conversations.get().byId[here.id]?.workspaceId === workspaceId;
};
/** Beside the conversation when it works in the same workspace, else on a page of its own. */
export function openReview({ id, workspaceId }: Pick<Review, "id" | "workspaceId">): void {
  if (!isBeside(workspaceId)) return go({ screen: "review", id });
  reviews.set((state) => ({ ...state, beside: id }));
  showPanel("review");
}

/** What the choice of a review begins with. `files` are those that can be ticked when there are too many lines. */
export type Starting = { workspaceId: string; conversationId: string | null; of: ReviewSubject; files: { path: string; lines: number }[]; wish: string };
export const starting = createStore<Starting | null>(null);
export async function startReview({ workspaceId, conversationId, of, wish }: Starting, depth: Review["depth"], only?: string[]): Promise<void> {
  const review = await call("reviews.start", { workspaceId, of, depth, ...(conversationId && { conversationId }), ...(only && { only }), ...(wish.trim() && { wish: wish.trim() }) });
  putReview(review);
  openReview(review);
}

/** Puts findings into a conversation as comments that wait for the next message. Without one, new agent work begins. */
export async function sendFindings({ workspaceId, conversationId }: Pick<Review, "workspaceId" | "conversationId">, findings: readonly Finding[]): Promise<void> {
  await attempt(async () => {
    const here = route.get();
    let to = here.screen === "conversation" && isBeside(workspaceId) ? here.id : conversationId !== null && conversations.get().byId[conversationId] ? conversationId : null;
    to ??= (await call("conversations.create", { kind: "agent", workspaceId })).id;
    for (const { path, line, quote, problem } of findings) await call("comments.save", { conversationId: to, target: { kind: "finding", path, side: "new", from: line, to: line, quote, hash: "" }, text: problem });
    if (here.screen === "conversation" && here.id === to) { if (isNarrow()) closePanel(); } else go({ screen: "conversation", id: to });
  });
}
