import { DamagedContent, type FolderEntry, readFolder } from "./objects.ts";

/** What a state has at a path. The hash of a folder says what is in it. */
export type TreeEntry = Pick<FolderEntry, "kind" | "hash">;
type Store = { read(hash: string): Promise<Buffer | undefined> };

async function listOf(store: Store, hash: string | undefined): Promise<FolderEntry[]> {
  if (hash === undefined) return [];
  const bytes = await store.read(hash);
  const list = bytes && readFolder(bytes);
  // A list can come from another computer. What such a name leads to is looked at again before anything is written there.
  if (!list || list.some(({ name }) => name === "" || name === "." || name === ".." || name.includes("/"))) throw new DamagedContent();
  return list;
}
/** Whether two entries are the same for whoever writes files. A folder is one, whatever is in it. */
export const isSameEntry = (a: TreeEntry | undefined, b: TreeEntry | undefined): boolean => a?.kind === b?.kind && (a === undefined || a.kind === "folder" || a.hash === b?.hash);

/** Every path that two states differ in, each folder before what is in it. Folders that are equal are not opened. An undefined state is an empty one. */
export async function differences(store: Store, from: string | undefined, to: string | undefined): Promise<Map<string, { before?: TreeEntry; after?: TreeEntry }>> {
  const found = new Map<string, { before?: TreeEntry; after?: TreeEntry }>();
  const open: { at: string; before: string | undefined; after: string | undefined }[] = from === to ? [] : [{ at: "", before: from, after: to }];
  for (let folder = open.pop(); folder; folder = open.pop()) {
    const [old, late] = [await listOf(store, folder.before), new Map((await listOf(store, folder.after)).map((entry) => [entry.name, entry]))];
    const note = (name: string, before: FolderEntry | undefined, after: FolderEntry | undefined) => {
      const path = folder.at ? `${folder.at}/${name}` : name;
      if (!isSameEntry(before, after)) found.set(path, { ...(before ? { before: { kind: before.kind, hash: before.hash } } : {}), ...(after ? { after: { kind: after.kind, hash: after.hash } } : {}) });
      const [below, above] = [before?.kind === "folder" ? before.hash : undefined, after?.kind === "folder" ? after.hash : undefined];
      if (below !== above) open.push({ at: path, before: below, after: above });
    };
    for (const entry of old) { note(entry.name, entry, late.get(entry.name)); late.delete(entry.name); }
    for (const entry of late.values()) note(entry.name, undefined, entry);
  }
  return found;
}

/** The names of all contents of a state: of its files and links, and of the lists of its folders with its own. */
export async function contentsIn(store: Store, root: string): Promise<{ files: Set<string>; lists: Set<string> }> {
  const files = new Set<string>(), lists = new Set([root]);
  const open = [root];
  for (let hash = open.pop(); hash !== undefined; hash = open.pop()) {
    for (const entry of await listOf(store, hash)) {
      if (entry.kind !== "folder") files.add(entry.hash);
      else if (!lists.has(entry.hash)) { lists.add(entry.hash); open.push(entry.hash); }
    }
  }
  return { files, lists };
}

/** Which contents of a state are not in the store, at most `most`. What is in a folder is known only once its list is there. `whole` remembers folders with nothing missing. */
export async function missingOf(store: Store & { missing(hashes: readonly string[]): Promise<string[]> }, root: string, most: number, whole: Set<string>): Promise<{ missing: string[]; more: boolean }> {
  const missing = new Set<string>(), seen = new Set<string>();
  const lists = [root];
  for (let level = lists.splice(0); level.length; level = lists.splice(0)) {
    const open = level.filter((hash) => !whole.has(hash) && !seen.has(hash));
    for (const hash of open) seen.add(hash);
    const away = new Set(await store.missing(open));
    for (const hash of away) missing.add(hash);
    const files = new Set<string>();
    for (const hash of new Set(open)) if (!away.has(hash)) for (const entry of await listOf(store, hash)) if (entry.kind === "folder") lists.push(entry.hash); else files.add(entry.hash);
    for (const hash of await store.missing([...files])) missing.add(hash);
  }
  if (!missing.size) for (const hash of seen) whole.add(hash);
  // The lists of folders come first, because they were found first on every level.
  return { missing: [...missing].slice(0, most), more: missing.size > most };
}
