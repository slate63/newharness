import type { ServerInfo } from "@newharness/protocol";
import { call } from "./calls.ts";
import { serverInfo } from "./server-info.ts";

/** Asks again who the user is and what this server offers. */
export async function refreshInfo(): Promise<ServerInfo> {
  const info = await call("server.info", {});
  serverInfo.set((state) => ({ ...state, info }));
  return info;
}
