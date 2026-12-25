import { SandboxEgress } from "@newharness/core/workspace/egress";
import { closedPolicy, type ConnectionRecord, type Dialer, type HelperControl } from "@newharness/nethelper";
import type { WayOut } from "./commands.ts";

/** Folder ids are the server's own, so they are written in a way that any header can carry. */
const write = (folderId: string): string => encodeURIComponent(folderId);
/** For which folder a connection was made, or null for this computer's own. */
export const folderOf = ({ user }: Pick<ConnectionRecord, "user">): string | null => (user ? decodeURIComponent(user) : null);

/**
 * What a command may reach. Each command has a socket of its own that knows its hosts, and the network helper is told of the hosts of all that run
 * now. `refused` hears of each host that a command wanted and was not given.
 */
export function wayOutOf(options: { folder: string; dial: Dialer; control: Pick<HelperControl, "apply">; refused: (entry: ConnectionRecord) => void }): WayOut {
  const egress = new SandboxEgress(options.folder, options.dial);
  const open = new Map<string, { folderId: string; hosts: readonly string[] }>();
  const apply = () => options.control.apply({ ...closedPolicy, hosts: { sandbox: [...new Set([...open.values()].flatMap(({ hosts }) => hosts))] } });
  return {
    open: async (key, folderId, hosts) => {
      open.set(key, { folderId, hosts });
      await apply();
      // Also without a host, because a refusal tells the person what the command wanted.
      return await egress.socket(key, { user: write(folderId), purpose: "sandbox", hosts: () => [...hosts], evenIfNone: true }) as string;
    },
    close: async (key) => {
      const entry = open.get(key);
      if (!entry) return;
      open.delete(key);
      for (const host of egress.takeRefused(key)) {
        options.refused({ at: new Date().toISOString(), user: write(entry.folderId), purpose: "sandbox", host, port: 0, allowed: false, reason: "not allowed for this command", bytesUp: 0, bytesDown: 0 });
      }
      egress.close(key);
      await apply();
    },
  };
}
