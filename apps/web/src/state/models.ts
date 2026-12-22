import type { Connection, ConnectionModel, ModelRef, ModelRoles } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

type ModelsState = { connections: Connection[] | null; roles: ModelRoles | null };
const empty: ModelsState = { connections: null, roles: null };
export const models = createStore<ModelsState>(empty);
onLeft(() => models.set(empty));

export async function loadModels(): Promise<void> {
  const [connections, roles] = await Promise.all([call("models.connections", {}), call("models.roles", {})]);
  models.set((state) => ({ ...state, connections, roles }));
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

export async function setMainModel(main: ModelRef): Promise<void> {
  const roles = await call("models.setRoles", { main });
  models.set((state) => ({ ...state, roles }));
}

onPushed((event) => {
  if (event.type === "models.changed") void attempt(loadModels);
});

export const sameModel = (a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean =>
  a !== null && a !== undefined && a.connectionId === b?.connectionId && a.model === b.model;

/** File names and repository paths are long; the last part is what people recognise. */
export const shortModelName = (model: string): string => (model.split("/").at(-1) ?? model).replace(/\.gguf$/i, "");

/** The short name, or the whole one where two models of a connection would look the same. */
export function nameAmong(model: string, others: readonly { id: string }[]): string {
  const name = shortModelName(model);
  return others.some(({ id }) => id !== model && shortModelName(id) === name) ? model : name;
}

export function findModel(connections: Connection[] | null, ref: ModelRef | null | undefined): { connection: Connection; model: ConnectionModel } | null {
  const connection = connections?.find((each) => each.id === ref?.connectionId);
  const model = connection?.models.find((each) => each.id === ref?.model);
  return connection && model ? { connection, model } : null;
}

export const modelLabel = (ref: ModelRef | null | undefined): string =>
  ref ? nameAmong(ref.model, models.get().connections?.find((each) => each.id === ref.connectionId)?.models ?? []) : strings.chat.modelGone;
/** For a reply, which says only the name of its model. */
export const answeredLabel = (model: string): string =>
  nameAmong(model, models.get().connections?.find((each) => each.models.some(({ id }) => id === model))?.models ?? []);
