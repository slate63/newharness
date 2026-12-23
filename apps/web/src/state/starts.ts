import type { Params, Result, Start, StartDraft } from "@newharness/protocol";
import { useEffect } from "react";
import { attempt, call } from "./calls.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** All that starts by itself. Null until the screen asked for it. A new list each time something changed, also when a run began or ended. */
export const starts = createStore<Start[] | null>(null);
onLeft(() => starts.set(null));

let latest = 0;
async function loadStarts(): Promise<void> {
  const turn = ++latest;
  const list = await call("starts.list", {});
  // A later request knows more.
  if (turn === latest) starts.set(list);
}
onPushed((event) => { if (event.type === "starts.changed" && starts.get()) void attempt(loadStarts, () => undefined); });

export function useStarts(): Start[] | null {
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => { if (online) void attempt(loadStarts); }, [online]);
  return useStore(starts);
}

export async function saveStart(given: Params<"starts.save">): Promise<Start> {
  const saved = await call("starts.save", given);
  starts.set((list) => list && [...list.filter(({ id }) => id !== saved.id), saved].toSorted((a, b) => (a.id < b.id ? -1 : 1)));
  return saved;
}
/** What the person chose, without what the server adds. */
export function chosenIn({ id: _id, version: _version, nextRunAt: _next, last: _last, address: _address, problem: _problem, ...draft }: Start): StartDraft { return draft; }
export const deleteStart = async (id: string): Promise<void> => { await call("starts.delete", { id }); starts.set((list) => list?.filter((each) => each.id !== id) ?? null); };
export type MadeSecret = Result<"starts.newSecret">;
export const newSecret = (id: string): Promise<MadeSecret> => call("starts.newSecret", { id });
