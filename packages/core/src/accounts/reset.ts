import { dropDevices } from "../devices/devices.ts";
import { pauseAll } from "../notices/devices.ts";
import type { DatabaseConfig } from "../storage/database-config.ts";
import { Store } from "../storage/database.ts";
import { FileSecretStore } from "../storage/secrets.ts";
import { Accounts, nameKey } from "./accounts.ts";

/** For someone who lost the device with their authenticator app. Their password still protects the account. */
export function dropSecondFactor(dataDir: string, database: DatabaseConfig, username: string): boolean {
  const tables = new Store(database, { exclusive: false });
  try {
    const accounts = new Accounts(tables.server, new FileSecretStore(dataDir));
    const user = accounts.users().find((entry) => nameKey(entry.username) === nameKey(username));
    if (user) {
      accounts.removeSecondFactor(user);
      accounts.endAllSessions(user.id);
      // The server runs in a process of its own and is not told, so what it would do is done here.
      pauseAll(tables.server, user.id);
      const computers = dropDevices(tables.server, user.id);
      if (computers) accounts.audit(user.username, "computers removed with all sessions", String(computers));
    }
    return user !== undefined;
  } finally { tables.close(); }
}

/** For the command inside the container; works beside a running server. */
export function issueResetCode(dataDir: string, database: DatabaseConfig, username: string): string | undefined {
  const tables = new Store(database, { exclusive: false });
  try {
    const accounts = new Accounts(tables.server, new FileSecretStore(dataDir));
    const user = accounts.users().find((entry) => nameKey(entry.username) === nameKey(username));
    if (!user) return undefined;
    accounts.audit(user.username, "reset code made inside the container");
    return accounts.issueCode("reset", { userId: user.id });
  } finally { tables.close(); }
}
