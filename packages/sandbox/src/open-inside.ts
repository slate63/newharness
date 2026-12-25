import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";
import { dirname, join, parse, relative, sep } from "node:path";

const pathOnly = process.platform === "linux" ? 0o10000000 : 0; // O_PATH
const isDescriptor = /^\/proc\/self\/fd\/\d+$/;

/** Whether an opened folder has a path here that leads to it whatever takes its name. Where it has none, nothing below a folder is changed, see `steadily`. */
export const foldersHold: boolean = process.platform === "linux" || process.platform === "darwin";
/** The path to an opened folder itself: by its descriptor on Linux and by its number on the disk on a Mac. `path` is its name, for systems that have only that. */
export function pathOf(descriptor: number, path: string): string {
  if (process.platform === "linux") return `/proc/self/fd/${descriptor}`;
  if (process.platform !== "darwin") return path;
  const { dev, ino } = fstatSync(descriptor, { bigint: true });
  return `/.vol/${dev}/${ino}`;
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
    current = openSync(root, pathOnly | constants.O_DIRECTORY | (isDescriptor.test(root) ? 0 : constants.O_NOFOLLOW));
    for (const [index, step] of steps.entries()) {
      const last = index === steps.length - 1;
      const at: string = `${pathOf(current as number, "")}/${step}`;
      const next: number = last ? openSync(at, flags | constants.O_NOFOLLOW, mode) : openSync(at, pathOnly | constants.O_DIRECTORY | constants.O_NOFOLLOW);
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
const mostTries = 20;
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
      const descriptor = openSync(path, flags);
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
