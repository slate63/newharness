import type { CatalogueModel, Connection, ConnectionModel, Download, ModelRef, ModelRoles } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

type ModelsState = { connections: Connection[] | null; roles: ModelRoles | null; downloads: Download[]; catalogue: CatalogueModel[] | null };
const empty: ModelsState = { connections: null, roles: null, downloads: [], catalogue: null };
export const models = createStore<ModelsState>(empty);
onLeft(() => models.set(empty));

export async function loadModels(): Promise<void> {
  const [connections, roles] = await Promise.all([call("models.connections", {}), call("models.roles", {})]);
  models.set((state) => ({ ...state, connections, roles }));
}

/** Only the administrator may see these. */
export async function loadDownloads(): Promise<void> {
  const [catalogue, downloads] = await Promise.all([call("models.catalogue", {}), call("models.downloads", {})]);
  models.set((state) => ({ ...state, catalogue, downloads }));
}

export function putConnection(connection: Connection): void {
  models.set((state) => {
    const others = state.connections ?? [];
    const known = others.some((other) => other.id === connection.id);
    return { ...state, connections: known ? others.map((other) => (other.id === connection.id ? connection : other)) : [...others, connection] };
  });
}

export function dropConnection(id: string): void {
  models.set((state) => ({ ...state, connections: state.connections?.filter((connection) => connection.id !== id) ?? null }));
}

export function putModel(connectionId: string, model: ConnectionModel): void {
  const connection = models.get().connections?.find((each) => each.id === connectionId);
  if (connection) putConnection({ ...connection, models: connection.models.map((each) => (each.id === model.id ? model : each)) });
}

export function putDownload(download: Download): void {
  models.set((state) => {
    const known = state.downloads.some((other) => other.id === download.id);
    return { ...state, downloads: known ? state.downloads.map((other) => (other.id === download.id ? download : other)) : [...state.downloads, download] };
  });
}

export const dropDownload = (id: string): void => models.set((state) => ({ ...state, downloads: state.downloads.filter((download) => download.id !== id) }));

export async function setMainModel(main: ModelRef): Promise<void> {
  const roles = await call("models.setRoles", { main });
  models.set((state) => ({ ...state, roles }));
}

onPushed((event) => {
  if (event.type === "models.changed") void attempt(loadModels);
  if (event.type === "download.changed") {
    putDownload(event.download);
    if (event.download.state === "done" && models.get().catalogue) void attempt(loadDownloads);
  }
});

export const sameModel = (a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean =>
  a !== null && a !== undefined && a.connectionId === b?.connectionId && a.model === b.model;

/** File names and repository paths are long; the last part is what people recognise. */
export const shortModelName = (model: string): string => (model.split("/").at(-1) ?? model).replace(/\.gguf$/i, "");

export function findModel(connections: Connection[] | null, ref: ModelRef | null | undefined): { connection: Connection; model: ConnectionModel } | null {
  const connection = connections?.find((each) => each.id === ref?.connectionId);
  const model = connection?.models.find((each) => each.id === ref?.model);
  return connection && model ? { connection, model } : null;
}

export const modelLabel = (ref: ModelRef | null | undefined): string => (ref ? shortModelName(ref.model) : strings.chat.modelGone);
