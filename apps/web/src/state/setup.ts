import type { SetupStatus } from "@newharness/protocol";
import { call } from "./calls.ts";
import { onLeft } from "./session.ts";
import { createStore } from "./store.ts";

/** Where the offer to set up with the assistant is shown. */
export type OfferPlace = "start" | "settings";
/** Closing it on the first screen leaves it in Settings. Closing it there removes it from both. */
export type Dismissed = "nowhere" | "start" | "everywhere";

/** Stands above the store, which reads it as soon as this file is loaded. */
const dismissedKey = "newharness.setup-dismissed";
export const setup = createStore<{ status: SetupStatus | null; dismissed: Dismissed }>({ status: null, dismissed: readDismissed() });
onLeft(() => setup.set((state) => ({ ...state, status: null })));

/** A server without this request, or with its built-in MCP server switched off, has nothing to offer, so a failure is not shown. */
export async function loadSetup(): Promise<void> {
  const status = await call("setup.status", {}).catch(() => null);
  setup.set((state) => ({ ...state, status }));
}

/** How many steps this person could still do. The server cannot see a backup made outside it and always calls it optional, so that alone does not keep the offer open. */
export const stepsLeft = (status: SetupStatus | null): number => status?.steps.filter(({ id, state }) => state === "todo" || (state === "optional" && id !== "backup")).length ?? 0;
export const isDismissed = (place: OfferPlace, dismissed: Dismissed): boolean => dismissed === "everywhere" || dismissed === place;

function readDismissed(): Dismissed {
  try {
    const stored = localStorage.getItem(dismissedKey);
    return stored === "start" || stored === "everywhere" ? stored : "nowhere";
  } catch {
    return "nowhere";
  }
}
export function dismissSetup(place: OfferPlace): void {
  const dismissed = place === "start" ? "start" : "everywhere";
  setup.set((state) => ({ ...state, dismissed }));
  try {
    localStorage.setItem(dismissedKey, dismissed);
  } catch {
    // Storage may be switched off; the offer then comes back when the page is reloaded.
  }
}
