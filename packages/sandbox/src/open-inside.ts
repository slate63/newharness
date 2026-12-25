import { closeSync, constants, fstatSync, lstatSync, openSync, statSync } from "node:fs";
import { dirname, join, parse, relative, sep } from "node:path";
import { isMainThread } from "node:worker_threads";

const pathOnly = process.platform === "linux" ? 0o10000000 : 0; // O_PATH
const isDescriptor = /^\/proc\/self\/fd\/\d+$/;
const mostTries = 20;

/**
 * Whether an opened folder can be reached here whatever takes its name, see `inFolder`. Where it cannot, nothing below a folder is changed, see `steadily`.
 * The way on a Mac moves the whole process for a moment. A thread beside the main one cannot do that, and the main process of the desktop app must not:
 * its windows and the libraries below them run in it too. Electron calls that one "browser".
 */
export const foldersHold: boolean = process.platform === "linux" || (process.platform === "darwin" && isMainThread && (process as { type?: string }).type !== "browser");
/** What `inFolder` and `openInside` take for an opened folder itself. `path` is its name, for systems that have only that. On a Mac nothing else can use this. */
export function pathOf(descriptor: number, path: string): string {
  if (!foldersHold) return path;
  return process.platform === "linux" ? `/proc/self/fd/${descriptor}` : `/dev/fd/${descriptor}`;
}
/**
 * Does something with one name in an opened folder. `work` gets the path to the folder and may neither wait nor call this again.
 * Linux has a path to what is open. A Mac has none: it makes names of `/.vol/<disk>/<number>` again before it follows them, so a link that is put there in
 * that moment would be followed. The folder that a process stands in is held by the system itself, so there the process steps into the folder, makes sure
 * that it is the opened one, and steps back.
 */
export function inFolder<T>(at: string, work: (at: string) => T): T {
  const descriptor = process.platform === "darwin" ? /^\/dev\/fd\/(\d+)$/.exec(at)?.[1] : undefined;
  if (descriptor === undefined) return work(at);
  const wanted = fstatSync(Number(descriptor), { bigint: true });
  let before = "/";
  try { before = process.cwd(); } catch { /* That folder is gone. */ }
  try {
    let failed: unknown;
    for (let tries = 0; tries < mostTries; tries++) {
      let same = false;
      try {
        process.chdir(`/.vol/${wanted.dev}/${wanted.ino}`);
        const stands = statSync(".", { bigint: true });
        same = stands.dev === wanted.dev && stands.ino === wanted.ino;
      } catch (error) { failed = error; }
      if (same) return work(".");
    }
    throw failed ?? Object.assign(new Error("The folder is gone."), { code: "ENOENT" });
  } finally { try { process.chdir(before); } catch { process.chdir("/"); } }
}

/**
 * Opens something below `root` without following a link at any step, so a link planted by a command
 * (or swapped in while we look) cannot lead outside. The root itself may be no link either: somebody else can put one
 * in the place of a folder that belongs to them. Returns undefined when it is absent or a link.
 */
export function openInside(root: string, path: string, flags: number = pathOnly || constants.O_RDONLY, mode?: number): number | undefined {
  const steps = relative(root, path).split(sep).filter(Boolean);
  if (steps[0] === "..") return undefined;
  if (!foldersHold) return openByName(root, join(root, ...steps), flags);
  let current: number | undefined;
  try {
    // What is open already is named by its descriptor, which counts as a link.
    current = inFolder(root, (at) => openSync(at, pathOnly | constants.O_DIRECTORY | (isDescriptor.test(root) ? 0 : constants.O_NOFOLLOW)));
    for (const [index, step] of steps.entries()) {
      const last = index === steps.length - 1;
      const next: number = inFolder(pathOf(current as number, ""), (at) => (last ? openSync(`${at}/${step}`, flags | constants.O_NOFOLLOW, mode) : openSync(`${at}/${step}`, pathOnly | constants.O_DIRECTORY | constants.O_NOFOLLOW)));
      closeSync(current as number);
      current = next;
    }
    const opened = current as number;
    current = undefined;
    // O_PATH with O_NOFOLLOW opens the link itself; refuse that too.
    if (fstatSync(opened).isSymbolicLink()) {
      closeSync(opened);
      return undefined;
    }
    return opened;
  } catch (error) {
    if (current !== undefined) closeSync(current);
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/**
 * Opens a folder by its real path: undefined when it is gone, or when a link stands anywhere on the way by now. With `pathOf` it is then the same
 * folder for as long as it is open. Undefined too where `foldersHold` is false.
 */
export function openReal(path: string): number | undefined {
  if (process.platform !== "darwin") return foldersHold ? openInside("/", path, constants.O_RDONLY | constants.O_DIRECTORY) : undefined;
  const noLinkAnywhere = 0x20000000; // O_NOFOLLOW_ANY
  try { return openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | noLinkAnywhere); } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/** The clock of a disk goes in steps of up to 16 ms. A folder that changed less than this long ago could change again without another time. */
const settledMs = 50;
const wait = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** The folders from the top of the disk down to `folder` as they are now. Undefined when one of them is missing or a link. */
function standing(folder: string): { stamp: string; settled: boolean } | undefined {
  const stamps: string[] = [];
  let settled = true, path = parse(folder).root;
  try {
    for (const step of ["", ...relative(path, folder).split(sep).filter(Boolean)]) {
      path = join(path, step);
      const stat = lstatSync(path, { bigint: true });
      if (!stat.isDirectory()) return undefined;
      stamps.push(`${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`);
      if ([stat.mtimeMs, stat.ctimeMs].some((ms) => Math.abs(Date.now() - Number(ms)) < settledMs)) settled = false;
    }
  } catch { return undefined; }
  return { stamp: stamps.join(" "), settled };
}
/**
 * Looks at something in `folder` by its name. Where `foldersHold` is false, a folder on the way could be swapped for a link and back meanwhile. That changes
 * the time of the folder it lies in, so what was seen counts only when no folder from the top of the disk down has changed; otherwise `drop` gets it and it is done again.
 * Undefined when a folder on the way is missing or a link. Only for looking: a change that went elsewhere could not be taken back.
 */
export function steadily<T>(folder: string, work: () => T, drop?: (seen: T) => void): T | undefined {
  if (foldersHold) return work();
  for (let tries = 0; tries < mostTries; tries++) {
    const before = standing(folder);
    if (!before) return undefined;
    if (!before.settled) { wait(settledMs); continue; }
    let seen: { value: T } | { error: unknown };
    try { seen = { value: work() }; } catch (error) { seen = { error }; }
    if (standing(folder)?.stamp === before.stamp) {
      if ("error" in seen) throw seen.error;
      return seen.value;
    }
    if ("value" in seen) drop?.(seen.value);
  }
  throw Object.assign(new Error("A folder on the way keeps changing."), { code: "EBUSY" });
}
function openByName(root: string, path: string, flags: number): number | undefined {
  if (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT)) throw Object.assign(new Error("Nothing is changed by its name here."), { code: "EACCES" });
  try {
    return steadily(path === join(root) ? root : dirname(path), () => {
      // Opened first and judged then, so that nothing can change between a look at the name and its use.
      const descriptor = openSync(path, flags | (constants.O_NOFOLLOW ?? 0));
      let same = false;
      try {
        const opened = fstatSync(descriptor, { bigint: true });
        const named = lstatSync(path, { bigint: true });
        same = !named.isSymbolicLink() && named.dev === opened.dev && named.ino === opened.ino;
      } finally { if (!same) closeSync(descriptor); }
      return same ? descriptor : undefined;
    }, (descriptor) => { if (descriptor !== undefined) closeSync(descriptor); });
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}
