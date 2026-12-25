import type { Share, SharedWithMe } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { refreshInfo } from "./info.ts";
import { noFilters, setFilters } from "./library.ts";
import { go } from "./route.ts";
import { serverInfo } from "./server-info.ts";
import { onLeft, onOpened, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** What this person shares and what is shared with them. Null until a screen asked for it, and while sharing is off. `changes` counts what the server said about any of it. */
export const shares = createStore<{ mine: Share[] | null; withMe: SharedWithMe[] | null; changes: number }>({ mine: null, withMe: null, changes: 0 });
onLeft(() => shares.set({ mine: null, withMe: null, changes: 0 }));

const isOn = (): boolean => (serverInfo.get().info?.sharing ?? "off") !== "off";
/** Whether the administrator allows it. */
export const useSharing = (): boolean => useStore(serverInfo, ({ info }) => (info?.sharing ?? "off") !== "off");

let asked = 0;
export async function loadShares(): Promise<void> {
  const mineNow = ++asked;
  const [mine, withMe] = isOn() ? await Promise.all([call("shares.list", {}), call("shares.withMe", {})]) : [null, null];
  if (mineNow === asked) shares.set((state) => ({ ...state, mine, withMe }));
}
/** Makes a shared copy the person's own and opens it: an item in the library, a chat as a chat. */
export const takeShare = (id: string): Promise<unknown> => attempt(async () => {
  const { conversationId, itemId } = await call("shares.copy", { id });
  if (itemId === null) return go({ screen: "conversation", id: conversationId });
  // With a filter it might not be in the list.
  setFilters(noFilters);
  go({ screen: "library", id: itemId });
});
/** Nobody asked for this here, so nobody is told when it fails. */
const quietly = (action: () => Promise<unknown>): void => void attempt(action, () => undefined);
onPushed((event) => {
  if (event.type !== "shares.changed") return;
  shares.set((state) => ({ ...state, changes: state.changes + 1 }));
  quietly(async () => {
    // It is also said when the administrator switches sharing on or off.
    await refreshInfo();
    await loadShares();
  });
});
onOpened(() => { if (shares.get().mine) quietly(loadShares); shares.set((state) => ({ ...state, changes: state.changes + 1 })); });
