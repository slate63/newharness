/**
 * Runs a command with no network of its own: a user and network namespace holding only loopback.
 * Everything else is unchanged, so it reaches other processes over sockets in the run folder.
 */
export function confinedCommand(command: readonly string[]): string[] {
  return ["bwrap", "--unshare-user", "--unshare-net", "--dev-bind", "/", "/", "--die-with-parent", "--", ...command];
}

/**
 * The same for a kernel that gives the container no user namespaces: a system call filter that allows private sockets only. It also works
 * inside a namespace, and holds for everything the command starts.
 */
export function withoutNetwork(command: readonly string[]): string[] {
  return ["/usr/local/lib/newharness/no-network", ...command];
}

/** Keeps other processes of the same user out of one: they can then not open its memory, its environment or its files. */
export const keepOut = { LD_PRELOAD: "/usr/local/lib/newharness/keep-out.so" };

/** A Node program kept closed in this way. It is set for that program alone, because `bwrap` cannot work with it; and no signal opens a debugger. */
export const keptOut = (args: readonly string[]): string[] => ["env", `LD_PRELOAD=${keepOut.LD_PRELOAD}`, process.execPath, "--disable-sigusr1", ...args];
