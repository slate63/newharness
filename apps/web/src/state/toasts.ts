import { createStore } from "./store.ts";

export type Toast = { id: number; tone: "info" | "error"; text: string; action?: { label: string; run: () => void } };
export const toasts = createStore<{ list: Toast[] }>({ list: [] });
let nextId = 1;

export function dismissToast(id: number): void {
  toasts.set(({ list }) => ({ list: list.filter((toast) => toast.id !== id) }));
}

/** Errors stay until dismissed; news goes away by itself. */
export function showToast(tone: Toast["tone"], text: string, action?: Toast["action"]): void {
  const id = nextId++;
  const toast: Toast = action ? { id, tone, text, action } : { id, tone, text };
  toasts.set(({ list }) => ({ list: [...list.filter((other) => other.text !== text), toast].slice(-4) }));
  if (tone === "info") setTimeout(() => dismissToast(id), 6000);
}
