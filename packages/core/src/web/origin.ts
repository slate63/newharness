import type { IncomingMessage } from "node:http";
import type { CoreConfig } from "../config.ts";

export type Origins = { origin: string; panelOrigin: string };

/**
 * The address the browser is using. It is fixed when it was set where the server is started. On a home network it is whatever address and port
 * led here: the network helper has already refused every host name that is not a home network's own or was not added, and says itself whether the
 * connection was encrypted. A proxy in front speaks plain http to it, so there the name says that the browser came over https.
 */
export function originsOf(config: Pick<CoreConfig, "origin" | "panelOrigin" | "homeNetwork" | "fronts">, request: Pick<IncomingMessage, "headers">): Origins {
  const host = request.headers.host ?? "";
  if (!config.homeNetwork || !URL.canParse(`https://${host}`)) return { origin: config.origin, panelOrigin: config.panelOrigin };
  const safe = new URL(`https://${host}`).origin;
  const origin = request.headers["x-nh-scheme"] === "https" || config.fronts?.().includes(safe) ? safe : new URL(`http://${host}`).origin;
  return { origin, panelOrigin: origin };
}

/** Whether the browser says the request comes from this server's own page. */
export const sameOrigin = (config: CoreConfig, request: IncomingMessage): boolean => request.headers.origin === originsOf(config, request).origin;

/** The API key a program sent. Other kinds of `Authorization`, which a proxy in front may add, are not ours. */
export const keyOf = (request: Pick<IncomingMessage, "headers">): string | undefined => /^Bearer +(nh_\S*)$/i.exec(request.headers.authorization ?? "")?.[1];

/** For uploads: a browser must be on our own page and say so. With a key the cookie is not looked at, so there is nothing another site could borrow. */
export const fromOwnPageOrKey = (config: CoreConfig, request: IncomingMessage): boolean => keyOf(request) !== undefined || (request.headers["x-nh-request"] === "1" && sameOrigin(config, request));

/**
 * The name of the session's cookie. Browsers take one that begins with `__Host-` only over https and from the very host it is for, so no page at a
 * neighbouring name can plant one. A server whose address is set where it is started keeps the name it had, so that nobody is signed out.
 */
export const sessionCookieName = (config: Pick<CoreConfig, "homeNetwork">, origin: string): string => (config.homeNetwork && origin.startsWith("https:") ? "__Host-nh_session" : "nh_session");

/** The value of a cookie. One that comes twice counts as none: a page elsewhere may have planted the second, and nothing says which is which. */
export function onlyCookie(request: Pick<IncomingMessage, "headers">, name: string): string | undefined {
  const values = (request.headers.cookie ?? "").split(";").map((each) => each.trim()).filter((each) => each.startsWith(`${name}=`));
  return values.length === 1 ? values[0]?.slice(name.length + 1) : undefined;
}

/** Browsers keep a Secure cookie only from https or from the machine itself. */
export const keepsSecureCookies = (origin: string): boolean => { const { protocol, hostname } = new URL(origin); return protocol === "https:" || hostname === "localhost"; };
