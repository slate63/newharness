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

/** Keeps other processes of the same user out of one that can use the network. */
export const keepOut = { LD_PRELOAD: "/usr/local/lib/newharness/keep-out.so" };
