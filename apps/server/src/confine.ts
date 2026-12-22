/**
 * Runs a command with no network of its own: a user and network namespace holding only loopback.
 * Everything else is unchanged, so it reaches other processes over sockets in the run folder.
 */
export function confinedCommand(command: readonly string[]): string[] {
  return ["bwrap", "--unshare-user", "--unshare-net", "--dev-bind", "/", "/", "--die-with-parent", "--", ...command];
}
