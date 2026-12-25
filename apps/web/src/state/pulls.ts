import type { Pull, Workspace } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { go, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { showPanel } from "./view.ts";

/** What the server says of pull requests, and the one that is shown beside a conversation. */
type PullsState = { byId: Record<string, Pull>; beside: string | null };
const empty: PullsState = { byId: {}, beside: null };
export const pulls = createStore<PullsState>(empty);
onLeft(() => pulls.set(empty));

/** An answer that comes late does not replace a newer one. */
export const putPull = (pull: Pull): void => pulls.set((state) => ((state.byId[pull.id]?.version ?? 0) > pull.version ? state : { ...state, byId: { ...state.byId, [pull.id]: pull } }));
onPushed((event) => { if (event.type === "pull.changed") putPull(event.pull); });

/** All of a workspace, in place of those that are known. */
function putAll(workspaceId: string, list: readonly Pull[]): void {
  pulls.set((state) => ({ ...state, byId: { ...Object.fromEntries(Object.entries(state.byId).filter(([, pull]) => pull.workspaceId !== workspaceId)), ...Object.fromEntries(list.map((pull) => [pull.id, pull])) } }));
}
export const loadPulls = async (workspaceId: string): Promise<void> => putAll(workspaceId, await call("pulls.list", { workspaceId }));
/** Asks the host. */
export const refreshPulls = async (workspaceId: string): Promise<void> => putAll(workspaceId, await call("pulls.refresh", { workspaceId }));
export async function refreshPull(id: string): Promise<void> { for (const pull of await call("pulls.refresh", { id })) putPull(pull); }

export const usePull = (id: string | null): Pull | null => useStore(pulls, ({ byId }) => (id === null ? null : (byId[id] ?? null)));
/** Open ones first, then the newest. */
export function usePullsOf(workspaceId: string): Pull[] {
  const byId = useStore(pulls, (state) => state.byId);
  return Object.values(byId).filter((pull) => pull.workspaceId === workspaceId).toSorted((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.number - a.number);
}

/** Beside the conversation when it works in the same workspace, else on a page of its own. */
export function openPull(pull: Pull): void {
  putPull(pull);
  const here = route.get();
  if (here.screen !== "conversation" || conversations.get().byId[here.id]?.workspaceId !== pull.workspaceId) return go({ screen: "pull", id: pull.id });
  pulls.set((state) => ({ ...state, beside: pull.id }));
  showPanel("pull");
}

/** Whether what is changed here can go to this pull request: the workspace stands on its branch. */
export const standsOn = (pull: Pull, workspace: Workspace | null): boolean => workspace?.git?.branch === pull.head || workspace?.git?.branch === `pull/${pull.number}`;
/** Without a word when it fails: nobody asked for it. */
export const lookAgain = (id: string): Promise<unknown> => attempt(async () => putPull(await call("pulls.get", { id })), () => undefined);
