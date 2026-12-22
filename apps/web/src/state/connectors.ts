import type { Connector, Result } from "@newharness/protocol";
import { useEffect } from "react";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export type Resource = Result<"connectors.resources">[number] & { connectorId: string; connector: string };
/** `resources` are asked for only when somebody wants to attach one, and again after a connector changed. */
export const connectors = createStore<{ list: Connector[] | null; resources: Resource[] | null }>({ list: null, resources: null });
onLeft(() => connectors.set({ list: null, resources: null }));

export async function loadConnectors(): Promise<void> {
  const list = await call("connectors.list", {});
  connectors.set({ list, resources: null });
}
onPushed((event) => {
  if (event.type === "connectors.changed") void attempt(loadConnectors);
});

export function putConnector(connector: Connector): void {
  connectors.set(({ list, resources }) => {
    const known = list ?? [];
    return { resources, list: known.some((each) => each.id === connector.id) ? known.map((each) => (each.id === connector.id ? connector : each)) : [...known, connector] };
  });
}
/** Runs a request whose answer is the changed connector. A problem becomes a message. */
export const change = (request: Promise<Connector>): Promise<boolean | undefined> => attempt(async () => { putConnector(await request); return true; });

/** What ready connectors offer to attach, asked for while `wanted`. A connector that fails to answer is left out. */
export function useResources(wanted: boolean): Resource[] | null {
  const { list, resources } = useStore(connectors);
  const missing = wanted && resources === null && list !== null;
  useEffect(() => {
    if (!missing) return;
    const ready = (connectors.get().list ?? []).filter((each) => each.enabled && each.state === "ready");
    void Promise.all(ready.map(({ id, name }) => call("connectors.resources", { id }).then((found) => found.map((each): Resource => ({ ...each, connectorId: id, connector: name })), (): Resource[] => [])))
      .then((found) => connectors.set((state) => ({ ...state, resources: found.flat() })));
  }, [missing]);
  return resources;
}
