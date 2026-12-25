import type { By } from "../workfiles/kept.ts";
import { FileError, openFiles, protectedNames, type WorkspaceFiles } from "./files.ts";

/**
 * What is remembered while a command runs that can take hours, such as a terminal. A protected file that turns up meanwhile was made by the command,
 * unless somebody said that they brought it.
 */
export type ProtectedGuard = {
  /** What others brought: paths, with what `contentOf` said of each. */
  remembered: ReadonlyMap<string, string>;
  /** Resolves when nobody is bringing files right now. */
  settled(): Promise<void>;
  /** Keeps what stands at a path, so that its history can bring it back. */
  keep(path: string, by: By): Promise<void>;
  end(): void;
};
export const noGuard = (): ProtectedGuard => ({ remembered: new Map(), settled: async () => {}, keep: async () => {}, end: () => {} });

/** What the sandbox cannot mount because it is not there yet. A repository that a command makes is ordinary; its hooks and config are never used by the server. */
const watched = protectedNames.filter((name) => !name.startsWith(".git/"));
const isOrBelow = (path: string, name: string) => path === name || path.startsWith(`${name}/`);

/** Everything at or below a protected name now. A file is told from another by its place on the disk, its size and its time, so nothing has to be read. */
export type ProtectedNow = ReadonlyMap<string, string>;
export async function protectedNow(root: string): Promise<ProtectedNow> {
  const files = openFiles(root, { caller: "unpack" });
  const found = new Map<string, string>();
  const note = (path: string, { kind, inode, bytes, modifiedMs }: { kind: string; inode: number; bytes: number; modifiedMs: number }) => { found.set(path, kind === "folder" ? kind : `${kind}:${inode}:${bytes}:${modifiedMs}`); };
  for (const name of watched) {
    const stat = await files.stat(name);
    if (!stat) continue;
    note(name, stat);
    if (stat.kind === "folder") await files.below(name, (each) => { if (each.named) note(each.path, each); });
  }
  return found;
}
async function contentOf(files: WorkspaceFiles, path: string): Promise<string> {
  const kind = (await files.stat(path))?.kind;
  return kind === "link" ? `link:${await files.readLink(path)}` : `${kind}:${await files.hash(path)}`;
}

/** The protected files that are new or others than before, leaving out what `isOwn` names, with their content. */
export async function broughtSince(root: string, before: ProtectedNow, isOwn: (path: string) => boolean): Promise<Map<string, string>> {
  const files = openFiles(root, { caller: "unpack" });
  const brought = new Map<string, string>();
  for (const [path, stamp] of await protectedNow(root)) if (stamp !== "folder" && before.get(path) !== stamp && !isOwn(path)) brought.set(path, await contentOf(files, path));
  return brought;
}

/** Removes the protected files that a command made or changed, each kept first where that is possible, and names them. */
export async function removeMade(root: string, before: ProtectedNow, guard: ProtectedGuard, by: By): Promise<string[]> {
  await guard.settled();
  const files = openFiles(root, { caller: "unpack" });
  const now = await protectedNow(root);
  const removed: string[] = [];
  const take = async (path: string): Promise<void> => {
    // What cannot be kept goes all the same: left there, it could run something later.
    await guard.keep(path, by).catch(() => undefined);
    try { await files.remove(path, { everything: true }); removed.push(path); } catch { /* It is gone already. */ }
  };
  for (const name of watched) {
    const below = [...now].filter(([path]) => isOrBelow(path, name));
    if (!below.length) continue;
    if (!before.has(name) && !below.some(([path]) => guard.remembered.has(path))) { await take(name); continue; }
    for (const [path, stamp] of below) {
      if (stamp === "folder" || before.get(path) === stamp || guard.remembered.get(path) === (await contentOf(files, path))) continue;
      await take(path);
    }
  }
  return removed;
}

/** In a repository that was there before, these lead git to other settings or to programs. The person's own git would follow them. */
const inRepository = [".git/hooks", ".git/config", ".git/info", ".git/config.worktree", ".git/commondir", ".git/gitdir"];
/** What stands under the protected names of a person's own folder. What is there is mounted read-only, but for a link, which a command can put another thing in place of. */
export type StandingNames = ReadonlyMap<string, string>;
export async function standingNames(root: string): Promise<StandingNames> {
  const files = openFiles(root, { caller: "unpack" });
  const found = new Map<string, string>();
  const isRepository = (await files.stat(".git"))?.kind === "folder";
  for (const name of [".git", ...watched, ...(isRepository ? inRepository : [])]) {
    const stat = await files.stat(name);
    if (stat) found.set(name, stat.kind === "link" ? `link:${stat.inode}` : "there");
  }
  return found;
}
const mostAside = 100;
/**
 * Gives what turned up under a protected name while a command ran another name, where no program reads it by itself. It is not deleted, because the person
 * can have put it there meanwhile. Gives the line that says so, or "". A repository that the command made itself is ordinary.
 */
export async function setAside(root: string, before: StandingNames): Promise<string> {
  const files = openFiles(root, { caller: "unpack" });
  const moved: string[] = [], stayed: string[] = [];
  let there: StandingNames;
  // The command itself is done, and its result counts.
  try { there = await standingNames(root); } catch { return "It is not known whether something was made under a protected name. Tell the user."; }
  for (const [name, now] of there) {
    const then = before.get(name);
    if (name === ".git" || (name.startsWith(".git/") && !before.has(".git")) || then === now || then === "there") continue;
    let to: string | undefined;
    for (let n = 1; n <= mostAside && to === undefined; n++) {
      const other = `${name}.set-aside${n === 1 ? "" : `-${n}`}`;
      try { await files.move(name, other); to = other; } catch (error) { if (!(error instanceof FileError && error.fileCode === "EEXIST")) break; }
    }
    if (to === undefined) stayed.push(name); else moved.push(`${name} is now ${to}`);
  }
  return [moved.length ? `Set aside because the name is protected: ${moved.join(", ")}` : "", stayed.length ? `Protected, but could not be set aside: ${stayed.join(", ")}. Tell the user.` : ""].filter(Boolean).join(". ");
}
