import type { Catalogue, CatalogueEntry, Plugin, PluginScan, Result } from "@newharness/protocol";
import { useEffect } from "react";
import { uploadPlugin } from "../protocol-client.ts";
import { attempt, call } from "./calls.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

type PluginsState = { list: Plugin[] | null; catalogues: Catalogue[] | null; /** What somebody looks at before it is installed. */ scan: PluginScan | null };
const empty: PluginsState = { list: null, catalogues: null, scan: null };
export const plugins = createStore<PluginsState>(empty);
onLeft(() => plugins.set(empty));

const loadPlugins = async (): Promise<void> => { const list = await call("plugins.list", {}); plugins.set({ list }); };
export const loadCatalogues = async (): Promise<void> => { const catalogues = await call("catalogues.list", {}); plugins.set({ catalogues }); };
onPushed((event) => {
  // An agreement elsewhere changes what a part of a plugin says here.
  if (["plugins.changed", "hooks.changed", "helpers.changed", "connectors.changed"].includes(event.type) && plugins.get().list) void attempt(loadPlugins);
});
/** Asked for again whenever the screen opens. */
export function usePlugins(): Plugin[] | null {
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => { if (online) void attempt(async () => { await Promise.all([loadPlugins(), loadCatalogues()]); }); }, [online]);
  return useStore(plugins, ({ list }) => list);
}

export const stageFile = async (file: File): Promise<void> => { const scan = await uploadPlugin(file); plugins.set({ scan }); };
export const stageAddress = async (url: string): Promise<void> => { const scan = await call("plugins.stage", { url }); plugins.set({ scan }); };
export function discardPlugin(): void {
  const { scan } = plugins.get();
  plugins.set({ scan: null });
  // Whatever stays is deleted by the server after an hour.
  if (scan) void call("plugins.discard", { stagingId: scan.stagingId }).catch(() => undefined);
}
export async function installPlugin(stagingId: string, forAll: boolean): Promise<Plugin> {
  const plugin = await call("plugins.install", { stagingId, forAll });
  plugins.set({ scan: null });
  await loadPlugins();
  return plugin;
}
const changed = async (request: Promise<Plugin>): Promise<Plugin> => { const plugin = await request; plugins.set(({ list }) => ({ list: list?.map((each) => (each.id === plugin.id ? plugin : each)) ?? null })); return plugin; };
export const updatePlugin = (id: string, change: { enabled?: boolean; checkWeekly?: boolean }): Promise<Plugin> => changed(call("plugins.update", { id, ...change }));
export const goBack = (id: string): Promise<Plugin> => changed(call("plugins.goBack", { id }));
export const removePlugin = async (id: string): Promise<void> => { await call("plugins.remove", { id }); await loadPlugins(); };
/** Whether there is a newer version. It opens like one that is added. */
export async function lookForNewer(id: string): Promise<boolean> {
  const scan = await call("plugins.look", { id });
  if (scan) plugins.set({ scan });
  return scan !== null;
}
export type PartText = Result<"plugins.part">;
export const readPart = (of: { stagingId: string } | { id: string }, part: string): Promise<PartText> => call("plugins.part", { ...of, part });
export const readCatalogue = async (id: string): Promise<CatalogueEntry[]> => { const entries = await call("catalogues.read", { id }); await loadCatalogues(); return entries; };
export const saveCatalogue = async (url: string): Promise<void> => { await call("catalogues.save", { url }); await loadCatalogues(); };
export const deleteCatalogue = async (id: string): Promise<void> => { await call("catalogues.delete", { id }); await loadCatalogues(); };
