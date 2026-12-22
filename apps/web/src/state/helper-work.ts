import type { HelperWork, Params } from "@newharness/protocol";
import { call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** The work of the helpers that are open on this page. The server sends it only while they are. */
export type HelperRef = Params<"conversations.openHelper">;
const keyOf = ({ id, callId, taskId }: HelperRef): string => JSON.stringify([id, callId, taskId]);
export const helperWork = createStore<{ byKey: Readonly<Record<string, HelperWork>> }>({ byKey: {} });
export const workOf = (ref: HelperRef) => ({ byKey }: { byKey: Readonly<Record<string, HelperWork>> }): HelperWork | null => byKey[keyOf(ref)] ?? null;

const lookedAt = new Set<string>();
const put = (key: string, work: HelperWork): void => helperWork.set(({ byKey }) => ({ byKey: { ...byKey, [key]: work } }));

/** What is already known stays on screen until the answer is here. When the helpers have just ended there is none: the result has it all. */
export async function lookAt(ref: HelperRef): Promise<void> {
  const key = keyOf(ref);
  lookedAt.add(key);
  try {
    const work = await call("conversations.openHelper", ref);
    if (lookedAt.has(key)) put(key, work);
  } catch { /* the connection comes back and asks again, or the call is over */ }
}
export function lookAway(ref: HelperRef): void {
  lookedAt.delete(keyOf(ref));
  call("conversations.closeHelper", ref).catch(() => undefined);
}
/** Nobody will look again soon. */
export function forgetHelper(ref: HelperRef): void {
  helperWork.set(({ byKey }) => { const { [keyOf(ref)]: _gone, ...rest } = byKey; return { byKey: rest }; });
}

onPushed((event) => {
  if (event.type !== "conversation.helper-work") return;
  const key = keyOf({ id: event.id, callId: event.work.callId, taskId: event.work.taskId });
  const known = helperWork.get().byKey[key];
  // Steps are left out while they stay the same, so without the first answer there is nothing to add this to.
  const steps = event.work.steps ?? known?.steps;
  if (steps && lookedAt.has(key)) put(key, { ...event.work, steps });
});
onLeft(() => { lookedAt.clear(); helperWork.set({ byKey: {} }); });
