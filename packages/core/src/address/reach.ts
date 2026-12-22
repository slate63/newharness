import { isHomeHost } from "@newharness/nethelper";
import type { CoreConfig } from "../config.ts";
import { looksPrivate } from "../server/model-handlers.ts";

/** Whether a name or address means something only at home. Each of the two knows endings that the other does not. */
export const isPrivateHost = (hostname: string): boolean => { const plain = hostname.replace(/\.$/, ""); return isHomeHost(plain) || looksPrivate(plain); };

/** Whether something on the internet could read a page of this server. Only an address the administrator set can say so. */
export function reach({ origin, homeNetwork }: Pick<CoreConfig, "origin" | "homeNetwork">): "home" | "public" {
  const { protocol, hostname } = new URL(origin);
  return !homeNetwork && protocol === "https:" && !isPrivateHost(hostname) ? "public" : "home";
}
