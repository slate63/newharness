import type { ChangesOverview } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { call, explain } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

const words = strings.files.changes;

/** What the open agent conversation changed in its workspace, as the server tells it. */
type ChangesState = { conversationId: string | null; overview: ChangesOverview | null; problem: string | null };
const empty: ChangesState = { conversationId: null, overview: null, problem: null };
export const changes = createStore<ChangesState>(empty);
onLeft(() => changes.set(empty));

/** Requests are numbered, so that an older answer that arrives late does not replace a newer one. */
let asked = 0;
let shown = 0;
export async function loadChanges(conversationId: string): Promise<void> {
  if (changes.get().conversationId !== conversationId) changes.set({ ...empty, conversationId });
  const number = ++asked;
  const put = (next: Partial<ChangesState>): void => {
    if (changes.get().conversationId !== conversationId || number < shown) return;
    shown = number;
    changes.set((state) => ({ ...state, ...next }));
  };
  try {
    put({ overview: await call("changes.overview", { conversationId }), problem: null });
  } catch (error) {
    put({ problem: explain(error) });
  }
}
onPushed((event) => {
  // Another branch has other changes.
  const id = event.type === "changes.changed" ? event.conversationId : event.type === "conversation.head" ? event.id : null;
  if (id !== null && id === changes.get().conversationId) void loadChanges(id);
});

export async function revertFile(conversationId: string, path: string): Promise<void> {
  await call("changes.revert", { conversationId, path });
  await loadChanges(conversationId);
}

/** In a folder that others use too, each file goes back by itself, and never all of them to a message. */
export const isShared = ({ source, rewind }: ChangesOverview): boolean => source === "snapshots" && !rewind;

/** Why the files stay as they are, or null when there is nothing to explain. */
export function whyNoUndo({ why, reason }: ChangesOverview): string | null {
  switch (why) {
    // Such a place has a sentence of its own, which only the server knows.
    case "not-here": return reason;
    case "too-large": return words.workspaceTooLarge;
    case "failed": return words.failed(reason);
    case "expired": return words.expired;
    default: return null;
  }
}
