import type { Catalogue, OpenedRepository, Params, Result } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { loadSkills, reviewFetched } from "./skills.ts";
import { createStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/** What Discover shows. Reading it asks no git host. */
type CataloguesState = { picked: Result<"catalogues.picked"> | null; sources: Catalogue[] | null };
const empty: CataloguesState = { picked: null, sources: null };
export const catalogues = createStore<CataloguesState>(empty);
onLeft(() => catalogues.set(empty));

export const loadPicked = async (): Promise<void> => { const picked = await call("catalogues.picked", {}); catalogues.set((state) => ({ ...state, picked })); };
export const loadSources = async (): Promise<void> => { const sources = await call("catalogues.list", {}); catalogues.set((state) => ({ ...state, sources })); };
onPushed((event) => {
  const { picked, sources } = catalogues.get();
  if ((event.type === "skills.changed" || event.type === "server.changed") && picked) void attempt(loadPicked);
  if (event.type === "catalogues.changed" && sources) void attempt(loadSources);
});

/** `owner/name` with the host before it, as people know it. */
export const sourceName = ({ address, repository }: { address: string; repository: string }): string => `${new URL(address).host}/${repository}`;

type Place = Params<"catalogues.save">;
const placeOf = ({ address, repository, ref, commit }: OpenedRepository, folder: string): Place => ({ address, repository, ref, commit, folder });
/** Fetches an address. With one skill in it, that one is shown at once, and there is nothing to choose from. */
export async function openAddress(address: string, projectId: string | null): Promise<OpenedRepository | null> {
  const opened = await call("catalogues.open", { address });
  const [only, another] = opened.skills;
  if (!only || another || only.problem) return opened;
  await reviewFetched({ from: "repository", ...placeOf(opened, only.folder) }, projectId);
  return null;
}
export const lookAt = (opened: OpenedRepository, folder: string, projectId: string | null): Promise<void> => reviewFetched({ from: "repository", ...placeOf(opened, folder) }, projectId);
export const keepSource = async (opened: OpenedRepository): Promise<void> => { await call("catalogues.save", placeOf(opened, opened.folder)); await loadSources(); };
export const removeSource = async (id: string): Promise<void> => { await call("catalogues.delete", { id }); await loadSources(); };
/** The server deletes its copy after an hour too, so a failure here needs no message. */
export const closeCopy = (): void => { call("catalogues.close", {}).catch(() => undefined); };

/** For administrators: lets members reach these hosts too. */
export async function allowHosts(hosts: string[]): Promise<void> {
  const { hostList } = await call("server.settings", {});
  await call("server.updateSettings", { hostList: [...new Set([...hostList, ...hosts])] });
  await loadPicked();
  showToast("info", strings.catalogues.allowed(hosts.join(", ")));
}

/** Asks the git hosts about every fetched skill. Gives what could not be asked. */
export async function lookForNewer(): Promise<Result<"catalogues.newer">["problems"]> {
  const { newer, problems } = await call("catalogues.newer", {});
  await loadSkills();
  if (newer > 0 || problems.length === 0) showToast("info", newer > 0 ? strings.catalogues.someNewer(newer) : strings.catalogues.noneNewer);
  return problems;
}
