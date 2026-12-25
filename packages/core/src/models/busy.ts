import { setTimeout as wait } from "node:timers/promises";
import { ModelError } from "@newharness/runtime";

const waits = [1000, 2000, 4000, 8000, 15_000, 30_000];
/** A program that asks for longer is asked again after this, because a place can become free earlier than it thought. */
const longest = 5 * 60_000;

/** Whether the model program only said that it is busy. It has then sent nothing of a reply. */
export const isBusy = (error: unknown): error is ModelError => error instanceof ModelError && error.busy !== undefined;

/** Waits before a busy program is asked again: as long as it said, or longer each time. Rejects when `signal` is aborted. */
export async function waitForModel({ busy }: ModelError, tries: number, signal: AbortSignal): Promise<void> {
  const asked = busy?.afterMs;
  const ms = asked === undefined ? (waits[Math.min(tries, waits.length - 1)] as number) : Math.min(longest, Math.max(1000, asked));
  await wait(ms, undefined, { signal });
}
