import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";
import { join, relative, sep } from "node:path";

const pathOnly = process.platform === "linux" ? 0o10000000 : 0; // O_PATH
const isDescriptor = /^\/proc\/self\/fd\/\d+$/;

/**
 * Opens something below `root` without following a link at any step, so a link planted by a command
 * (or swapped in while we look) cannot lead outside. The root itself may be no link either: somebody else can put one
 * in the place of a folder that belongs to them. Returns undefined when it is absent or a link.
 */
export function openInside(root: string, path: string, flags: number = pathOnly || constants.O_RDONLY, mode?: number): number | undefined {
  const steps = relative(root, path).split(sep).filter(Boolean);
  if (steps[0] === "..") return undefined;
  if (process.platform !== "linux") return openOnDevelopmentMachine(root, steps, flags, mode);
  let current: number | undefined;
  try {
    // What is open already is named by its descriptor, which counts as a link.
    current = openSync(root, pathOnly | constants.O_DIRECTORY | (isDescriptor.test(root) ? 0 : constants.O_NOFOLLOW));
    for (const [index, step] of steps.entries()) {
      const last = index === steps.length - 1;
      const at: string = `/proc/self/fd/${current}/${step}`;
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

/** Without `/proc` there is no race-free walk; good enough for a developer's own machine. */
function openOnDevelopmentMachine(root: string, steps: string[], flags: number, mode?: number): number | undefined {
  let path = root;
  for (const step of ["", ...steps]) {
    path = join(path, step);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
  }
  try {
    return openSync(path, flags | constants.O_NOFOLLOW, mode);
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}
