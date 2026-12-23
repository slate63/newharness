import type { OwnHelper, Params, Result } from "@newharness/protocol";
import { useEffect } from "react";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { projects } from "./projects.ts";
import { go, route } from "./route.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { workspaces } from "./workspaces.ts";

/** Every helper of the person, wherever it lies. `atOnce` is how many are switched on in the place that has the most. */
type HelpersState = { list: OwnHelper[] | null; atOnce: number };
const empty: HelpersState = { list: null, atOnce: 0 };
export const helpers = createStore<HelpersState>(empty);
onLeft(() => helpers.set(empty));

/** The helper that the next agent work is begun with, chosen on the helpers screen. It ends when the person leaves the screen for new work. */
export type Trying = { name: string; helper: NonNullable<Params<"conversations.create">["helper"]> };
export const trying = createStore<Trying | null>(null);
onLeft(() => trying.set(null));
let screen = route.get().screen;
route.subscribe(() => {
  if (screen === "agent" && route.get().screen !== "agent") trying.set(null);
  screen = route.get().screen;
});
/** Opens new agent work with the helper itself. One that is off or hidden can be tried too, by its text. */
export function tryHelper({ helper: { id, name, enabled, shadowedBy, placeId }, text }: ReadHelper): void {
  trying.set({ name, helper: enabled && !shadowedBy ? { id } : { text } });
  go({ screen: "agent", ...(placeId && { projectId: placeId }) });
}
export const tryChoice = (asked: Params<"helpers.tryChoice">): Promise<Result<"helpers.tryChoice">> => call("helpers.tryChoice", asked);

type Place = Params<"helpers.list">;
/** One place can be gone a moment after it was listed. The others still count. */
const listOf = (place: Place): Promise<OwnHelper[]> => call("helpers.list", place).catch((error: unknown) => { if (error instanceof RequestError && error.code === "not-found") return []; throw error; });

let latest = 0;
/** The server lists the helpers of one place at a time, together with the person's own. */
async function loadHelpers(): Promise<void> {
  const turn = ++latest;
  const inProjects = (projects.get().list ?? []).map(({ id }) => id);
  const inWorkspaces = (workspaces.get().list ?? []).filter(({ trusted }) => trusted).map(({ id }) => id);
  const [own, ...places] = await Promise.all([call("helpers.list", {}), ...inProjects.map((projectId) => listOf({ projectId })), ...inWorkspaces.map((workspaceId) => listOf({ workspaceId }))]);
  // A later request knows more.
  if (turn !== latest) return;
  const on = (list: OwnHelper[]): number => list.filter(({ enabled, shadowedBy }) => enabled && !shadowedBy).length;
  const found = places.flatMap((list, index) => list.filter(({ source }) => source === (index < inProjects.length ? "project" : "workspace")));
  helpers.set({ list: [...own, ...found], atOnce: Math.max(on(own), ...places.map(on)) });
}
onPushed((event) => {
  if (event.type === "helpers.changed" && helpers.get().list) void attempt(loadHelpers);
});

/** Asked for again whenever the screen opens, because nobody tells when a file in a workspace changes. */
export function useHelpers(): HelpersState {
  const online = useStore(link, ({ status }) => status === "open");
  const places = useStore(projects, ({ list }) => list?.map(({ id }) => id).join() ?? "");
  const trusted = useStore(workspaces, ({ list }) => list?.filter((each) => each.trusted).map(({ id }) => id).join() ?? "");
  useEffect(() => { if (online) void attempt(loadHelpers); }, [online, places, trusted]);
  return useStore(helpers);
}

export type ReadHelper = { helper: OwnHelper; text: string };
/** The file of a helper, and what the server makes of exactly this file. */
export async function readHelper(helper: OwnHelper): Promise<ReadHelper> {
  const { text, hash } = await call("helpers.read", { id: helper.id });
  if (hash === helper.hash) return { helper, text };
  const { source, placeId } = helper;
  const list = await call("helpers.list", source === "project" ? { projectId: placeId } : source === "workspace" ? { workspaceId: placeId } : {});
  const now = list.find(({ id }) => id === helper.id);
  if (now?.hash !== hash) throw new RequestError("conflict", strings.helpers.readAgain);
  return { helper: now, text };
}

export async function updateHelper(change: Params<"helpers.update">): Promise<void> {
  const next = await call("helpers.update", change);
  // By whom it is hidden depends on the place. The message that something changed brings that.
  helpers.set((state) => ({ ...state, list: state.list?.map((each) => (each.id === next.id ? { ...next, shadowedBy: each.shadowedBy } : each)) ?? null }));
}
export const saveHelper = (given: Params<"helpers.save">): Promise<OwnHelper> => call("helpers.save", given);
export const deleteHelper = async (id: string): Promise<void> => { await call("helpers.delete", { id }); };
