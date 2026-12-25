import type { Hook, Params, Result } from "@newharness/protocol";
import { useEffect } from "react";
import { RequestError } from "../protocol-client.ts";
import { attempt, call } from "./calls.ts";
import { projects } from "./projects.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { workspaces } from "./workspaces.ts";

/** Everything that happens at fixed points for this person, wherever it lies. Each place keeps the order in which its hooks run. */
export const hooks = createStore<{ list: Hook[] | null }>({ list: null });
onLeft(() => hooks.set({ list: null }));

/** One place can be gone a moment after it was listed. The others still count. */
const listOf = (place: Params<"hooks.list">): Promise<Hook[]> => call("hooks.list", place).catch((error: unknown) => { if (error instanceof RequestError && error.code === "not-found") return []; throw error; });

let latest = 0;
async function loadHooks(): Promise<void> {
  const turn = ++latest;
  const inProjects = (projects.get().list ?? []).map(({ id }) => id);
  const inWorkspaces = (workspaces.get().list ?? []).filter(({ trusted }) => trusted).map(({ id }) => id);
  const [own, ...places] = await Promise.all([call("hooks.list", {}), ...inProjects.map((projectId) => listOf({ projectId })), ...inWorkspaces.map((workspaceId) => listOf({ workspaceId }))]);
  // A later request knows more.
  if (turn !== latest) return;
  hooks.set({ list: [...own, ...places.flatMap((list, index) => list.filter(({ source }) => source === (index < inProjects.length ? "project" : "workspace")))] });
}
onPushed((event) => {
  if (event.type === "hooks.changed" && hooks.get().list) void attempt(loadHooks);
});

/** Asked for again whenever the screen opens, because nobody tells when a file in a workspace changes. */
export function useHooks(): Hook[] | null {
  const online = useStore(link, ({ status }) => status === "open");
  const places = useStore(projects, ({ list }) => list?.map(({ id }) => id).join() ?? "");
  const trusted = useStore(workspaces, ({ list }) => list?.filter((each) => each.trusted).map(({ id }) => id).join() ?? "");
  useEffect(() => { if (online) void attempt(loadHooks); }, [online, places, trusted]);
  return useStore(hooks, ({ list }) => list);
}

export type ReadHook = Result<"hooks.read">;
export const readHook = (id: string): Promise<ReadHook> => call("hooks.read", { id });
const put = (next: Hook): Hook => { hooks.set(({ list }) => ({ list: list?.map((each) => (each.id === next.id ? next : each)) ?? null })); return next; };
export const updateHook = async (id: string, enabled: boolean): Promise<Hook> => put(await call("hooks.update", { id, enabled }));
/** Agrees to exactly what was read. */
export const agreeHook = async (id: string, hash: string): Promise<Hook> => put(await call("hooks.agree", { id, hash }));
export const saveHook = (given: Params<"hooks.save">): Promise<Hook> => call("hooks.save", given);
export const deleteHook = async (id: string): Promise<void> => { await call("hooks.delete", { id }); };
export const tryHook = (asked: Params<"hooks.try">): Promise<Result<"hooks.try">> => call("hooks.try", asked);
