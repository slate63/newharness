import type { MemoryProposal } from "@newharness/protocol";
import { call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** Proposals wait here until the user answers. `changes` counts up whenever the memories themselves may have changed. */
export const memory = createStore<{ proposals: MemoryProposal[]; changes: number }>({ proposals: [], changes: 0 });
onLeft(() => memory.set({ proposals: [], changes: 0 }));

const accept = (proposals: MemoryProposal[]): void => memory.set(({ changes }) => ({ proposals, changes: changes + 1 }));
export const loadProposals = async (): Promise<void> => accept(await call("memory.proposals", {}));
onPushed((event) => {
  if (event.type === "memory.changed") accept(event.proposals);
});

/** `text` is given when the user changed the wording first. */
export async function decide(proposal: MemoryProposal, keep: boolean, text?: string): Promise<void> {
  await call("memory.decide", { id: proposal.id, accept: keep, ...(text !== undefined && { text }) });
  memory.set((state) => ({ proposals: state.proposals.filter((each) => each.id !== proposal.id), changes: state.changes + 1 }));
}
