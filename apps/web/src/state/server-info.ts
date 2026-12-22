import type { ServerInfo } from "@newharness/protocol";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export const serverInfo = createStore<{ info: ServerInfo | null; networkActive: boolean }>({ info: null, networkActive: false });

onPushed((event) => {
  if (event.type === "server.changed") {
    const { offline, modelReady } = event;
    serverInfo.set((state) => ({ ...state, info: state.info && { ...state.info, offline, modelReady } }));
  }
  if (event.type === "network.activity") serverInfo.set((state) => ({ ...state, networkActive: event.active }));
});
onLeft(() => serverInfo.set({ info: null, networkActive: false }));

export const useFeature = (name: string): boolean => useStore(serverInfo, ({ info }) => info?.features.includes(name) ?? false);
export const useIsAdministrator = (): boolean => useStore(serverInfo, ({ info }) => info?.user.role === "administrator");
