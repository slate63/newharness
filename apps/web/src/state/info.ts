import type { ServerInfo } from "@newharness/protocol";
import { call } from "./calls.ts";
import { serverInfo } from "./server-info.ts";
import { onPushed } from "./session.ts";

/** Asks again who the user is and what this server offers. */
export async function refreshInfo(): Promise<ServerInfo> {
  const info = await call("server.info", {});
  serverInfo.set((state) => ({ ...state, info }));
  return info;
}

// Whether a model is ready depends on the connections. The models themselves are asked for at the same moment, and a failure is told there.
onPushed((event) => {
  if (event.type === "models.changed") void refreshInfo().catch(() => undefined);
});
