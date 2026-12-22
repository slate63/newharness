import type { IncomingMessage } from "node:http";
import type { CoreConfig } from "../config.ts";

export type Origins = { origin: string; panelOrigin: string };

/**
 * The address the browser is using. It is fixed when the administrator set one. On a home network it is whatever address and port led here:
 * the network helper has already refused every host name that is not a home network's own.
 */
export function originsOf(config: Pick<CoreConfig, "origin" | "panelOrigin" | "homeNetwork">, request: Pick<IncomingMessage, "headers">): Origins {
  const address = `http://${request.headers.host ?? ""}`;
  if (!config.homeNetwork || !URL.canParse(address)) return { origin: config.origin, panelOrigin: config.panelOrigin };
  const { origin } = new URL(address);
  return { origin, panelOrigin: origin };
}

/** Whether the browser says the request comes from this server's own page. */
export const sameOrigin = (config: CoreConfig, request: IncomingMessage): boolean => request.headers.origin === originsOf(config, request).origin;

/** Browsers keep a Secure cookie only from https or from the machine itself. */
export const keepsSecureCookies = (origin: string): boolean => { const { protocol, hostname } = new URL(origin); return protocol === "https:" || hostname === "localhost"; };
