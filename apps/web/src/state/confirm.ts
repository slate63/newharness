import type { Confirm } from "../protocol-client.ts";
import { createStore } from "./store.ts";

/** The one password dialog. While `asking` is null nothing is shown; `busy` keeps it open while the answer is tried. */
export type Asking = { problem: string | null; needsCode: boolean; busy: boolean };
export const asking = createStore<{ current: Asking | null }>({ current: null });

let answer: ((value: Confirm | null) => void) | null = null;

export function askPassword(problem: string | null, needsCode: boolean): Promise<Confirm | null> {
  asking.set({ current: { problem, needsCode, busy: false } });
  return new Promise((resolve) => {
    answer = resolve;
  });
}

export function submitPassword(value: Confirm): void {
  asking.set(({ current }) => ({ current: current && { ...current, busy: true, problem: null } }));
  answer?.(value);
  answer = null;
}

export function closePassword(): void {
  asking.set({ current: null });
  answer?.(null);
  answer = null;
}
