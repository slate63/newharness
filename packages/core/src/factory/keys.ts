import { mayHoldKey } from "@newharness/protocol";

type Entry = { name: string; kind: "file" | "folder" | "link" };
/** `tracked` and `ignored`: paths in the workspace, of what git ignores with a slash after a folder. `list` gives what a folder holds. */
type Place = { tracked: readonly string[]; ignored: readonly string[]; list(path: string): Promise<Entry[]> };
/** So much that git ignores is asked for. One more says that there is more. */
export const mostIgnored = 10_000;
/** So many names are looked at inside folders that git ignores, for so long, and so many files that may hold a key are named. */
const usual = { ignored: mostIgnored, names: 50_000, ms: 10_000, keys: 50 };
/** Installed packages. They hold thousands of files, and nobody keeps a key of their own there. */
const packageFolders = new Set(["node_modules", "bower_components", ".pnpm-store", ".venv", "venv", "site-packages", "__pycache__", ".tox", ".nox"]);
const isPackages = (path: string): boolean => packageFolders.has(path.slice(path.lastIndexOf("/") + 1));
const breath = () => new Promise<void>((done) => { setImmediate(done); });

/** Files whose names say that they may hold a key. `whole`: these are all, without installed packages. `unseen`: folders that were not looked through to the end. */
export async function keysIn({ tracked, ignored, list }: Place, limits: Partial<typeof usual> = {}): Promise<{ keys: string[]; unseen: string[]; whole: boolean }> {
  const most = { ...usual, ...limits }, until = Date.now() + most.ms, among = ignored.slice(0, most.ignored), found = [...tracked, ...among.filter((path) => !path.endsWith("/"))], unseen = new Set<string>();
  // All that lie next to each other come before what is in them, so that a large folder leaves room for the others.
  const open = among.filter((path) => path.endsWith("/")).map((path) => path.slice(0, -1)).filter((path) => !isPackages(path)).map((path) => ({ path, top: `${path}/` }));
  let names = 0;
  for (const { path, top } of open) {
    if (names >= most.names || Date.now() > until) { unseen.add(top); continue; }
    let entries: Entry[];
    // It has no right to read, or it went away a moment ago.
    try { entries = await list(path); } catch { unseen.add(`${path}/`); continue; }
    names += entries.length;
    for (const { name, kind } of entries) {
      const its = `${path}/${name}`;
      if (kind !== "folder") found.push(its); else if (!isPackages(its)) open.push({ path: its, top });
    }
    // Looking through many folders must not hold up everyone on the server.
    await breath();
  }
  const keys = [...new Set(found)].filter(mayHoldKey).toSorted();
  return { keys: keys.slice(0, most.keys), unseen: [...unseen].toSorted().slice(0, most.keys), whole: unseen.size === 0 && ignored.length <= most.ignored && keys.length <= most.keys };
}
