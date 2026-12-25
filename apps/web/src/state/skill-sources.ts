import type { SkillSource, OpenedRepository, Params, Result } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { loadSkills, reviewFetched } from "./skills.ts";
import { createStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/** What Discover shows. Reading it asks no git host. */
type SkillSourcesState = { picked: Result<"skillSources.picked"> | null; sources: SkillSource[] | null };
const empty: SkillSourcesState = { picked: null, sources: null };
export const skillSources = createStore<SkillSourcesState>(empty);
onLeft(() => skillSources.set(empty));

export const loadPicked = async (): Promise<void> => { const picked = await call("skillSources.picked", {}); skillSources.set((state) => ({ ...state, picked })); };
export const loadSources = async (): Promise<void> => { const sources = await call("skillSources.list", {}); skillSources.set((state) => ({ ...state, sources })); };
onPushed((event) => {
  const { picked, sources } = skillSources.get();
  if ((event.type === "skills.changed" || event.type === "server.changed") && picked) void attempt(loadPicked);
  if (event.type === "skillSources.changed" && sources) void attempt(loadSources);
});

/** `owner/name` with the host before it, as people know it. */
export const sourceName = ({ address, repository }: { address: string; repository: string }): string => `${new URL(address).host}/${repository}`;

type Place = Params<"skillSources.save">;
const placeOf = ({ address, repository, ref, commit }: OpenedRepository, folder: string): Place => ({ address, repository, ref, commit, folder });
/** Fetches an address. With one skill in it, that one is shown at once, and there is nothing to choose from. */
export async function openAddress(address: string, projectId: string | null): Promise<OpenedRepository | null> {
  const opened = await call("skillSources.open", { address });
  const [only, another] = opened.skills;
  if (!only || another || only.problem) return opened;
  await reviewFetched({ from: "repository", ...placeOf(opened, only.folder) }, projectId);
  return null;
}
export const lookAt = (opened: OpenedRepository, folder: string, projectId: string | null): Promise<void> => reviewFetched({ from: "repository", ...placeOf(opened, folder) }, projectId);
export const keepSource = async (opened: OpenedRepository): Promise<void> => { await call("skillSources.save", placeOf(opened, opened.folder)); await loadSources(); };
export const removeSource = async (id: string): Promise<void> => { await call("skillSources.delete", { id }); await loadSources(); };
/** The server deletes its copy after an hour too, so a failure here needs no message. */
export const closeCopy = (): void => { call("skillSources.close", {}).catch(() => undefined); };

/** For administrators: lets members reach these hosts too. */
export async function allowHosts(hosts: string[]): Promise<void> {
  const { hostList } = await call("server.settings", {});
  await call("server.updateSettings", { hostList: [...new Set([...hostList, ...hosts])] });
  await loadPicked();
  showToast("info", strings.skillSources.allowed(hosts.join(", ")));
}

/** Asks the git hosts about every fetched skill. Gives what could not be asked. */
export async function lookForNewer(): Promise<Result<"skillSources.newer">["problems"]> {
  const { newer, problems } = await call("skillSources.newer", {});
  await loadSkills();
  if (newer > 0 || problems.length === 0) showToast("info", newer > 0 ? strings.skillSources.someNewer(newer) : strings.skillSources.noneNewer);
  return problems;
}
