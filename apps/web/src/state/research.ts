import type { Params, Research } from "@newharness/protocol";
import { RequestError } from "../protocol-client.ts";
import type { PlanDraft } from "../research/plan-draft.ts";
import { announce } from "./announcer.ts";
import { attempt, call } from "./calls.ts";
import { moveFiles, newChat } from "./drafts.ts";
import { useFeature } from "./server-info.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { useWebReady } from "./web.ts";

type ResearchState = { list: Research[] | null; /** Ended ones that the person closed on this page. */ dismissed: readonly string[]; /** Plans that are being changed, so that a look into another chat loses nothing. */ plans: Readonly<Record<string, PlanDraft>> };
const empty: ResearchState = { list: null, dismissed: [], plans: {} };
export const research = createStore<ResearchState>(empty);
/** The last step of each that was read out. */
const said = new Map<string, string>();
onLeft(() => { research.set(empty); said.clear(); });

export async function loadResearch(): Promise<void> {
  const list = await call("research.list", {});
  research.set((state) => ({ ...state, list }));
}
export function putResearch(one: Research): void {
  research.set((state) => {
    const { [one.id]: written, ...others } = state.plans;
    return {
      list: [one, ...(state.list ?? []).filter(({ id }) => id !== one.id)],
      dismissed: one.endedAt ? state.dismissed : state.dismissed.filter((id) => id !== one.id), plans: one.state === "asking" && written ? state.plans : others,
    };
  });
}
/** Runs a request whose answer is the changed research. A problem becomes a message. */
export const changeResearch = (request: Promise<Research>): Promise<true | undefined> => attempt(async () => { putResearch(await request); return true as const; });
export const dismissResearch = (id: string): void => research.set((state) => ({ ...state, dismissed: [...state.dismissed, id] }));
export const writePlan = (id: string, plan: PlanDraft): void => research.set((state) => ({ ...state, plans: { ...state.plans, [id]: plan } }));

/** Starts research in a chat that is made for it as the person set it up. Research does not read files that were chosen, so they wait in its message box. */
export async function researchInNewChat(chat: Params<"conversations.create">, ask: Omit<Params<"research.start">, "conversationId" | "projectId" | "model">): Promise<Research> {
  const { id } = await call("conversations.create", chat);
  try {
    const started = await call("research.start", { ...ask, conversationId: id });
    moveFiles(newChat, id);
    return started;
  } catch (error) {
    // Nobody wants an empty chat. When only the answer was lost, research may be at work there.
    if (!(error instanceof RequestError && error.code === "disconnected")) await call("conversations.delete", { id }).catch(() => undefined);
    throw error;
  }
}

const byAge = (a: Research, b: Research): number => a.createdAt.localeCompare(b.createdAt);
/** What stands above the message box of a chat: all that is under way, and how the last one ended until the person asks something else. `asked`: when they last did. */
export function shownOf({ list, dismissed }: Pick<ResearchState, "list" | "dismissed">, conversationId: string, asked: string | null): Research[] {
  const here = (list ?? []).filter((each) => each.conversationId === conversationId).toSorted(byAge);
  const last = here.at(-1);
  return here.filter((each) => !each.endedAt || (each === last && each.state !== "cancelled" && !dismissed.includes(each.id) && (asked === null || asked < each.endedAt)));
}

/** Reads out each step once, however often its numbers change or the card is drawn anew. */
export function sayOnce(id: string, step: string, text: string): void {
  if (said.get(id) === step) return;
  said.set(id, step);
  announce(text);
}

/** Whether this server can do research now. It searches, so opening pages alone is not enough. */
export const useResearchReady = (): boolean => { const offered = useFeature("research"), searches = useWebReady("search"); return offered && searches; };

onPushed((event) => {
  if (event.type === "research.changed") putResearch(event.research);
  if (event.type === "conversation.deleted") research.set((state) => ({ ...state, list: state.list?.filter((each) => each.conversationId !== event.id) ?? null }));
});
