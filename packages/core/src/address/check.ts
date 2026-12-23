import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import { type AddressCheck, type AddressCheckAnswer, AddressCheckRequest } from "@newharness/protocol";
import { WebSocketServer } from "ws";
import type { Upgrade } from "../feature.ts";
import { takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { sha256 } from "../storage/ids.ts";
import { onlyCookie, originsOf, sameOrigin } from "../web/origin.ts";
import type { Address } from "./address.ts";

export const checkPath = "/api/address-check";
const worksFor = 10 * 60_000;
const largest = 4096;
const perMinute = 10;
const cookieName = "__Secure-nh_check";
const ended = "This link has ended. Make a new one on the Address page.";

type Found = { secure: boolean; socket: boolean; cookie: boolean; worker: boolean };
const words: Record<keyof Found, string> = {
  secure: "The page was opened without encryption, or the browser does not count it as safe.",
  socket: "The page loads, but live updates do not. Switch on WebSocket in the proxy.",
  cookie: "The browser did not send back the cookie it was given, so nobody could stay signed in at this address.",
  worker: "The phone does not trust this certificate yet. Finish the steps for it first.",
};
/** What a browser has to find in order before an address is used. */
export const needed = ["secure", "socket", "cookie", "worker"] as const satisfies (keyof Found)[];

/** The one link that works now. It is only in memory: after a restart the administrator makes a new one. */
export class Checks {
  #live: { hash: string; until: number } | undefined;

  make(): { token: string; expiresAt: string } {
    const token = randomBytes(24).toString("base64url");
    const until = Date.now() + worksFor;
    this.#live = { hash: sha256(token), until };
    return { token, expiresAt: new Date(until).toISOString() };
  }
  /** Whether the link with this token still works. */
  take(token: string): boolean { return this.#live !== undefined && Date.now() < this.#live.until && sha256(token) === this.#live.hash; }
  /** What a browser found, with words for what failed. The link ends with it. Nothing when it had ended already. */
  report(token: string, found: Found): AddressCheck[] | undefined {
    if (!this.take(token)) return undefined;
    this.forget();
    return needed.map((id) => ({ id, ok: found[id], problem: found[id] ? "" : words[id] }));
  }
  forget(): void { this.#live = undefined; }
}

/** The value of the cookie. It is not the token, which must not come back in anything but a report. */
const markOf = (token: string): string => sha256(`check ${token}`).slice(0, 32);

/** `POST /api/address-check`: a browser says what works at the address that is being tried. It is not signed in there yet. */
export function checkRoute({ config }: Pick<Services, "config">, address: Address, checks: Checks): Route {
  const asked = new Map<string, number[]>();
  /** Whether this is more than one address may ask in a minute. */
  const tooMany = (from: string): boolean => {
    const since = Date.now() - 60_000;
    for (const [each, times] of asked) {
      const recent = times.filter((time) => time > since);
      if (recent.length) asked.set(each, recent); else asked.delete(each);
    }
    const times = asked.get(from) ?? [];
    if (times.length >= perMinute) return true;
    asked.set(from, [...times, Date.now()]);
    return false;
  };

  return async (request, response, url) => {
    if (url.pathname !== checkPath || request.method !== "POST") return false;
    const answer = (status: number, body: AddressCheckAnswer | { problem: string }, headers: Record<string, string> = {}) => {
      // What was not read would keep the connection from its next request.
      request.resume();
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }).end(JSON.stringify(body));
      return true;
    };
    const cookie = (value: string, seconds: number) => ({ "set-cookie": `${cookieName}=${value}; Path=${checkPath}; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}` });
    if (!sameOrigin(config, request) || request.headers["x-nh-request"] !== "1") return answer(403, { problem: "That request did not come from this server's own page." });
    const from = String(request.headers["x-nh-client"] ?? "");
    if (tooMany(from)) return answer(429, { problem: "Too many attempts. Try again in a minute." }, { "retry-after": "60" });
    const body = await takeBody(request, largest);
    if (!body) return answer(413, { problem: "That is too large." });
    let raw: unknown;
    try { raw = JSON.parse(body.toString("utf8")); } catch { raw = undefined; }
    const input = AddressCheckRequest.safeParse(raw);
    if (!input.success) return answer(400, { problem: "That is not a message of the page for the check." });

    const { proposed } = address.saved();
    const { token } = input.data;
    if (!proposed || !checks.take(token)) return answer(410, { problem: ended });
    if (input.data.step === "start") return answer(200, { checks: [] }, cookie(markOf(token), worksFor / 1000));
    const { secure, socket, worker } = input.data;
    const found = checks.report(token, { secure, socket, worker, cookie: onlyCookie(request, cookieName) === markOf(token) }) ?? [];
    const lookup = proposed.checks.filter(({ id }) => id === "lookup");
    // The link can be opened at any address of the server. That says nothing about the one that is being tried.
    if (originsOf(config, request).origin === new URL(proposed.url).origin) address.note(proposed.at, () => ({ checks: [...lookup, ...found], seenFrom: from }));
    return answer(200, { checks: [...lookup, ...found] }, cookie("", 0));
  };
}

/** `/api/address-check?token=`: shows a browser that live updates would arrive. */
export function checkUpgrade({ config }: Pick<Services, "config">, address: Address, checks: Checks): Upgrade {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const refuse = (socket: Duplex, status: string) => { socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`); return true; };
  return (request, socket, head) => {
    const [path, query] = (request.url ?? "").split("?");
    if (path !== checkPath || address.routeFor(request.headers.host)) return false;
    if (!sameOrigin(config, request)) return refuse(socket, "403 Forbidden");
    if (!address.saved().proposed || !checks.take(new URLSearchParams(query).get("token") ?? "")) return refuse(socket, "410 Gone");
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      ws.send(JSON.stringify({ ok: true }));
      ws.close();
    });
    return true;
  };
}
