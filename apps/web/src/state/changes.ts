import type { FileChange } from "@newharness/protocol";
import { call, explain } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** What the open agent conversation changed in its workspace. */
type ChangesState = { conversationId: string | null; list: FileChange[] | null; problem: string | null };
const empty: ChangesState = { conversationId: null, list: null, problem: null };
export const changes = createStore<ChangesState>(empty);
onLeft(() => changes.set(empty));

const mine = (conversationId: string, next: Partial<ChangesState>): void => changes.set((state) => (state.conversationId === conversationId ? { ...state, ...next } : state));

export async function loadChanges(conversationId: string): Promise<void> {
  if (changes.get().conversationId !== conversationId) changes.set({ ...empty, conversationId });
  try {
    mine(conversationId, { list: await call("changes.list", { conversationId }), problem: null });
  } catch (error) {
    mine(conversationId, { problem: explain(error) });
  }
}
onPushed((event) => {
  if (event.type === "changes.changed" && event.conversationId === changes.get().conversationId) void loadChanges(event.conversationId);
});

export const revertFile = async (conversationId: string, path: string): Promise<void> => mine(conversationId, { list: await call("changes.revert", { conversationId, path }) });
