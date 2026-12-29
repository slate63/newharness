import type { Workspace } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export const workspaces = createStore<{ list: Workspace[] | null }>({ list: null });
onLeft(() => workspaces.set({ list: null }));

export const loadWorkspaces = async (): Promise<void> => workspaces.set({ list: await call("workspaces.list", {}) });
onPushed((event) => {
  if (event.type === "workspaces.changed") void attempt(loadWorkspaces);
});

export function putWorkspace(workspace: Workspace): void {
  workspaces.set(({ list }) => {
    const known = list ?? [];
    return { list: known.some((each) => each.id === workspace.id) ? known.map((each) => (each.id === workspace.id ? workspace : each)) : [workspace, ...known] };
  });
}
/** Runs a request whose answer is the changed workspace. A problem becomes a message. */
export const changeWorkspace = (request: Promise<Workspace>): Promise<boolean | undefined> => attempt(async () => { putWorkspace(await request); return true; });
/** Whether it is there, as far as is known: not before the list is loaded. */
export const useIsThere = (id: string | null): boolean => useStore(workspaces, ({ list }) => list?.some((each) => each.id === id) ?? false);
/** Whether it is known that it is not there: not before the list is loaded, unless there never was one. */
export const useIsGone = (id: string | null): boolean => useStore(workspaces, ({ list }) => id === null || (list !== null && !list.some((each) => each.id === id)));
export const useWorkspace = (id: string | null | undefined): Workspace | null => useStore(workspaces, ({ list }) => list?.find((each) => each.id === id) ?? null);
