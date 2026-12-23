import { createStore } from "./store.ts";

/** `tag`: the conversation it tells of. */
export type Toast = { id: number; tone: "info" | "error"; text: string; action?: { label: string; run: () => void }; tag?: string };
export const toasts = createStore<{ list: Toast[] }>({ list: [] });
let nextId = 1;

export function dismissToast(id: number): void {
  toasts.set(({ list }) => ({ list: list.filter((toast) => toast.id !== id) }));
}

/** Takes back what was said of one conversation, or of every one. */
export function dismissTagged(tag?: string): void {
  toasts.set(({ list }) => ({ list: list.filter((toast) => toast.tag === undefined || (tag !== undefined && toast.tag !== tag)) }));
}

/** News goes after so many seconds in which the page could be seen. */
function dismissSeen(id: number, seconds: number): void {
  if (document.visibilityState !== "hidden") return void setTimeout(() => dismissToast(id), seconds * 1000);
  document.addEventListener("visibilitychange", () => dismissSeen(id, seconds), { once: true });
}

/** Errors stay until dismissed; news goes away by itself. A newer one of the same conversation takes the place of the older. */
export function showToast(tone: Toast["tone"], text: string, action?: Toast["action"], tag?: string, seconds = 6): void {
  const id = nextId++;
  const toast: Toast = { id, tone, text, ...(action && { action }), ...(tag !== undefined && { tag }) };
  toasts.set(({ list }) => ({ list: [...list.filter((other) => other.text !== text && (tag === undefined || other.tag !== tag)), toast].slice(-4) }));
  if (tone === "info") dismissSeen(id, seconds);
}
