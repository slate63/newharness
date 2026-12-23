import type { LibraryEntry, LibraryKind, PanelItem, Params, Result } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call, explain } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { startEdit } from "./item-edits.ts";
import { leaveItems, panel, showAlone } from "./panel.ts";
import { goInstead, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { view } from "./view.ts";

type ItemEntry = Extract<LibraryEntry, { kind: "item" }>;
type Page = Result<"library.list">;
/** Null stands for all kinds. A project is its id, `none` those without one. */
export type Filters = { query: string; kind: LibraryKind | null; project: { id: string } | "none" | null };
export const noFilters: Filters = { query: "", kind: null, project: null };
/** `listed` are the filters that the entries were found with. `opened` is the entry beside the list, which may be on none of its pages, and `missing` an id that leads to nothing. */
export type LibraryState = { filters: Filters; listed: Filters | null; entries: LibraryEntry[] | null; next: string | null; problem: string | null; opened: ItemEntry | null; missing: string | null };
const empty: LibraryState = { filters: noFilters, listed: null, entries: null, next: null, problem: null, opened: null, missing: null };
export const library = createStore<LibraryState>(empty);

/** One search for what was typed in a row, and one for several things that change at once. */
const pause = 250;
/** The server reads the text of an item for the list 10 seconds after the last change. */
const untilRead = 11_000;
let isOpen = false;
let asked = 0;
let soon: ReturnType<typeof setTimeout> | undefined;
let later: ReturnType<typeof setTimeout> | undefined;

export const idOf = (entry: LibraryEntry): string => (entry.kind === "item" ? entry.item.id : entry.id);
export const timeOf = (entry: LibraryEntry): string => (entry.kind === "item" ? entry.item.updatedAt : entry.at);
/** As the server puts them: by time, then by id, both compared as plain characters. */
const isAfter = (a: LibraryEntry, b: LibraryEntry): boolean => (timeOf(a) !== timeOf(b) ? timeOf(a) < timeOf(b) : idOf(a) < idOf(b));

/** The first page anew. Later pages that were loaded stay below it, if no entry can be missing between them. */
export function joinPages(old: Pick<LibraryState, "entries" | "next">, page: Page): Page {
  const last = page.entries.at(-1);
  if (page.next === null || !old.entries || !last) return page;
  const times = new Map(page.entries.map((entry) => [idOf(entry), timeOf(entry)]));
  if (!old.entries.some((entry) => times.get(idOf(entry)) === timeOf(entry))) return page;
  const rest = old.entries.filter((entry) => !times.has(idOf(entry)) && isAfter(entry, last));
  return rest.length ? { entries: [...page.entries, ...rest], next: old.next } : page;
}

/** An item only ever leaves its chat for the library. */
const changed = (entry: ItemEntry, item: PanelItem): ItemEntry => (item.conversationId === entry.item.conversationId ? { ...entry, item } : { ...entry, item, kept: true, projectId: null });
export function withItem(entries: LibraryEntry[], item: PanelItem): LibraryEntry[] {
  return entries.map((entry) => (entry.kind === "item" && entry.item.id === item.id ? changed(entry, item) : entry)).sort((a, b) => (isAfter(a, b) ? 1 : -1));
}

const paramsOf = ({ query, kind, project }: Filters): Params<"library.list"> => ({ ...(query.trim() && { query: query.trim() }), ...(kind && { kinds: [kind] }), ...(project && { projectId: project === "none" ? null : project.id }) });

export async function look(): Promise<void> {
  clearTimeout(soon);
  soon = undefined;
  const mine = ++asked;
  const { filters } = library.get();
  try {
    const page = await call("library.list", paramsOf(filters));
    if (mine === asked) library.set((state) => ({ ...state, ...(state.listed === filters ? joinPages(state, page) : page), listed: filters, problem: null }));
  } catch (error) {
    if (mine === asked) library.set((state) => ({ ...state, problem: explain(error) }));
  }
}
export const more = (): Promise<unknown> => attempt(async () => {
  const { listed, next } = library.get();
  if (!listed || next === null) return;
  const page = await call("library.list", { ...paramsOf(listed), after: next });
  library.set((state) => {
    if (state.listed !== listed || state.next !== next) return state;
    const known = new Set(state.entries?.map(idOf));
    return { ...state, entries: [...(state.entries ?? []), ...page.entries.filter((entry) => !known.has(idOf(entry)))], next: page.next };
  });
});
function lookSoon(): void {
  if (isOpen) soon ??= setTimeout(() => void look(), pause);
}
export function setFilters(change: Partial<Filters>): void {
  library.set((state) => ({ ...state, filters: { ...state.filters, ...change } }));
  clearTimeout(soon);
  soon = setTimeout(() => void look(), change.query === undefined ? 0 : pause);
}

/** While the library is on the screen it follows what changes. */
export function openLibrary(): () => void {
  isOpen = true;
  return () => {
    isOpen = false;
    clearTimeout(soon);
    clearTimeout(later);
    soon = undefined;
    library.set((state) => ({ ...state, opened: null, missing: null }));
    leaveItems();
  };
}
onLeft(() => {
  clearTimeout(soon);
  clearTimeout(later);
  soon = undefined;
  asked++;
  library.set(empty);
});

onPushed((event) => {
  if (!isOpen) return;
  const change = (entries: (all: LibraryEntry[]) => LibraryEntry[]): void => library.set((state) => (state.entries ? { ...state, entries: entries(state.entries) } : state));
  switch (event.type) {
    case "panel.changed": {
      const { item } = event;
      // What belongs to an incognito chat is never listed.
      if (conversations.get().byId[item.conversationId]?.incognito) return;
      const isListed = library.get().entries?.some((entry) => idOf(entry) === item.id);
      if (isListed) change((all) => withItem(all, item));
      else lookSoon();
      library.set((state) => (state.opened?.item.id === item.id ? { ...state, opened: changed(state.opened, item) } : state));
      clearTimeout(later);
      later = setTimeout(lookSoon, untilRead);
      return;
    }
    case "panel.deleted": return change((all) => all.filter((entry) => idOf(entry) !== event.id));
    case "conversation.deleted": return change((all) => all.filter((entry) => (entry.kind === "item" ? entry.item.conversationId : entry.conversationId) !== event.id));
    case "files.changed": case "projects.changed": return lookSoon();
  }
});

const isAt = (id: string): boolean => { const here = route.get(); return here.screen === "library" && here.id === id; };

/** Shows the item of the address beside the list, wherever in the library it is. */
export async function showEntry(id: string): Promise<void> {
  const found = await attempt(() => call("library.list", { item: id }));
  if (!found || !isAt(id)) return;
  const entry = found.entries[0];
  if (entry?.kind === "item") {
    library.set((state) => ({ ...state, opened: entry, missing: null }));
    return showAlone(entry.item);
  }
  // One that is being looked at stays chosen, so that the panel can say it is gone.
  if (view.get().panel === "items" && panel.get().shown === id) panel.set((state) => ({ ...state, items: [] }));
  else library.set((state) => ({ ...state, missing: id }));
}
/** Takes the place of the address, so that on a phone one step back closes the item and the next one leaves the library. */
export const openEntry = (id: string): void => goInstead({ screen: "library", id });
/** Once the panel is closed, the address no longer names the item. On a phone the browser first takes back the step of the panel. */
export function closeEntry(id: string): void {
  setTimeout(() => { if (isAt(id) && view.get().panel === null) goInstead({ screen: "library", id: null }); });
}

const words = strings.items.library;
const fresh = {
  markdown: { title: words.newDocumentTitle, content: "" },
  sheet: { title: words.newSheetTitle, content: "Name,Amount [number],Done [yes/no]\n,,\n" },
} as const;
/** An empty item that belongs to no chat, open for writing. */
export const createItem = (type: keyof typeof fresh): Promise<unknown> => attempt(async () => {
  const item = await call("panel.create", { type, ...fresh[type] });
  // Text that is being edited opens in the editor. A sheet is written in as it stands.
  if (type === "markdown") await startEdit(item);
  // With a filter it might not be in the list.
  setFilters(noFilters);
  openEntry(item.id);
});

/** The chat an item in the library was made in. Null for one that has none, and everywhere else. */
export function useChatOf(id: string): string | null {
  const isHere = useStore(route, ({ screen }) => screen === "library");
  const chat = useStore(library, ({ entries, opened }) => {
    const entry = opened?.item.id === id ? opened : entries?.find((each) => idOf(each) === id);
    return entry?.kind === "item" && !entry.kept ? entry.item.conversationId : null;
  });
  return isHere ? chat : null;
}
