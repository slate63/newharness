import { createStore } from "./store.ts";

/** Text for screen readers, spoken politely. Only the newest few stay in the page. */
export const announcements = createStore<{ list: { id: number; text: string }[] }>({ list: [] });
let nextId = 1;

export function announce(text: string): void {
  if (!text.trim()) return;
  announcements.set(({ list }) => ({ list: [...list.slice(-4), { id: nextId++, text }] }));
}
