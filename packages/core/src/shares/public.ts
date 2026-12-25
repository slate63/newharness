import { createHash, randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { SharedCopy } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import { originsOf } from "../web/origin.ts";
import { nothingPage, sharedPage, style, styleName, tooManyPage } from "./public-page.ts";
import type { ShareStore, StoredShare } from "./store.ts";

/** Below it are the addresses that anyone can open. `loggedPath` keeps them out of the log. */
export const sharePath = "/s/";
const secretBytes = 24;
const addressForm = /^\/s\/([\w-]{32})(?:\/item\/(\d{1,3}))?$/;
const minute = 60_000;
const mostForShare = 60;
const mostForSender = 120;
/** Frames of strangers that are open at once. The frames of the people here share a list of 500, and must not be pushed out of it. */
const mostFrames = 200;
/** Answers of one copy that are on their way at once, and how long one may take. Whoever asks and does not read would otherwise fill the memory. */
const mostUnfinished = 10;
const longestAnswer = 2 * minute;
const frameLife = 10 * minute;
/** An address of a frame is given again while it lasts at least this long. */
const frameLeft = 5 * minute;
const mostKept = 8;
const keptFor = 10 * minute;

export const newShareSecret = (): string => randomBytes(secretBytes).toString("base64url");
/** Only this is stored. The secret is as long as it is random, so a slow hash would add nothing. */
export const hashOfSecret = (secret: string): string => createHash("sha256").update(secret).digest("hex");

/** The share behind an address, if anyone may see it now. Asked again each time something of it is opened. */
function openWith(s: Pick<Services, "settings" | "accounts">, store: ShareStore, hash: string): StoredShare | undefined {
  if (s.settings().sharing !== "address") return undefined;
  const share = store.behind(hash);
  if (share?.audience !== "address" || (share.endsAt !== null && share.endsAt <= now())) return undefined;
  return s.accounts.user(share.ownerId)?.disabled === false ? share : undefined;
}

/** Counts requests within a minute. */
class Counter {
  readonly #most: number;
  #since = 0;
  #counts = new Map<string, number>();
  constructor(most: number) { this.#most = most; }
  /** Whether this one is too many. */
  isOver(key: string): boolean {
    const at = Date.now();
    // Also when the clock was set back.
    if (Math.abs(at - this.#since) >= minute) { this.#since = at; this.#counts = new Map(); }
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    return count > this.#most;
  }
}

/** Counts the answers that are on their way. */
class Unfinished {
  readonly #counts = new Map<string, number>();
  /** Whether there is room for this one. It then counts until it was sent or broken off. */
  admits(key: string, response: ServerResponse): boolean {
    const count = this.#counts.get(key) ?? 0;
    if (count >= mostUnfinished || response.destroyed) return false;
    this.#counts.set(key, count + 1);
    const timer = setTimeout(() => response.destroy(), longestAnswer).unref();
    response.once("close", () => {
      clearTimeout(timer);
      const left = (this.#counts.get(key) ?? 1) - 1;
      if (left > 0) this.#counts.set(key, left); else this.#counts.delete(key);
    });
    return true;
  }
}

type Kept = { copy: SharedCopy; /** In bytes, so that all answers send the same ones. */ html: Buffer | undefined; until: number };
/** Copies that were read and drawn a moment ago. Reading one of 3 MB again for every request would let strangers keep the server busy. */
class Drawn {
  readonly #store: ShareStore;
  readonly #kept = new Map<string, Kept>();
  constructor(store: ShareStore) { this.#store = store; }
  /** By the hash of the address too, because the page names it. */
  #entry(share: StoredShare, hash: string): Kept | undefined {
    for (const [key, { until }] of this.#kept) if (until < Date.now()) this.#kept.delete(key);
    const key = `${hash} ${share.revision}`;
    let entry = this.#kept.get(key);
    if (!entry) {
      // It can be withdrawn between the look at its row and this.
      try { entry = { copy: this.#store.read(share), html: undefined, until: Date.now() + keptFor }; } catch (error) {
        if (error instanceof UserError && error.code === "not-found") return undefined;
        throw error;
      }
      while (this.#kept.size >= mostKept) this.#kept.delete(this.#kept.keys().next().value as string);
      this.#kept.set(key, entry);
    }
    return entry;
  }
  copy(share: StoredShare, hash: string): SharedCopy | undefined { return this.#entry(share, hash)?.copy; }
  page(share: StoredShare, secret: string): Buffer | undefined {
    const entry = this.#entry(share, hashOfSecret(secret));
    if (entry) entry.html ??= Buffer.from(sharedPage(entry.copy, (index) => `${sharePath}${secret}/item/${index}`));
    return entry?.html;
  }
}

/**
 * `GET /s/<secret>` and `GET /s/<secret>/item/<n>`: a copy for whoever has its address. Nobody is signed in here: no cookie is looked at or set, whoever
 * asks. Everything unknown, withdrawn, ended or switched off gets the same answer.
 */
export function publicRoute(s: Services, store: ShareStore): Route {
  const [senders, shares, opened] = [new Counter(mostForSender), new Counter(mostForShare), new Counter(mostForShare)];
  const unfinished = new Unfinished();
  const drawn = new Drawn(store);
  const frames = new Map<string, { token: string; until: number }>();

  /** The address of the frame for one item, or nothing when too many are open. */
  const frameFor = (id: string, hash: string, index: number): string | undefined => {
    const at = Date.now();
    for (const [key, { until }] of frames) if (until <= at) frames.delete(key);
    const key = `${hash} ${index}`;
    const open = frames.get(key);
    if (open && open.until - at >= frameLeft && s.frames.take(open.token)) return open.token;
    if (!open && frames.size >= mostFrames) return undefined;
    // The one before would go on taking a place among the frames of the people here.
    if (open) s.frames.drop(open.token);
    // The address of a frame can be passed on too, so all is asked and counted again when it is opened.
    const admits = (response: ServerResponse): boolean => !opened.isOver(id) && unfinished.admits(id, response);
    const load = () => { const share = openWith(s, store, hash); return share && drawn.copy(share, hash)?.items[index]; };
    // A page's own script never runs for a stranger, in any browser.
    const token = s.frames.issue({ theme: "light", mode: "show", scripts: false, admits, load });
    frames.set(key, { token, until: at + frameLife });
    return token;
  };

  return async (request, response, url) => {
    if (!url.pathname.startsWith(sharePath)) return false;
    const { origin, panelOrigin } = originsOf(s.config, request);
    const isItem = /\/item\/[^/]*$/.test(url.pathname);
    const headers = {
      "content-security-policy": ["default-src 'none'", "style-src 'self'", "form-action 'none'", "base-uri 'none'", `frame-ancestors ${isItem ? "'self'" : "'none'"}`, `frame-src 'self' ${panelOrigin}/panel/`].join("; "),
      "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-dns-prefetch-control": "off", "cross-origin-opener-policy": "same-origin",
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()",
    };
    const answer = (status: number, body: string | Buffer, more: Record<string, string> = {}): true => {
      send(response, status, body, { ...headers, "content-type": "text/html; charset=utf-8", ...more });
      return true;
    };
    const nothing = (): true => answer(404, nothingPage);
    const tooMany = (): true => answer(429, tooManyPage, { "retry-after": "60" });
    if (request.method !== "GET") return nothing();
    if (url.pathname === sharePath + styleName) return answer(200, style, { "content-type": "text/css; charset=utf-8" });
    // Without the true address of who asks, all of them would be counted as one.
    if (s.config.countAddresses && senders.isOver(String(request.headers["x-nh-client"] ?? ""))) return tooMany();
    const [, secret, item] = addressForm.exec(url.pathname) ?? [];
    if (secret === undefined) return nothing();
    const hash = hashOfSecret(secret);
    const share = openWith(s, store, hash);
    if (!share) return nothing();
    if (shares.isOver(share.id)) return tooMany();
    if (item === undefined) {
      const page = drawn.page(share, secret);
      if (page === undefined) return nothing();
      return unfinished.admits(share.id, response) ? answer(200, page) : tooMany();
    }
    if (!drawn.copy(share, hash)?.items[Number(item)]) return nothing();
    const token = frameFor(share.id, hash, Number(item));
    return token === undefined ? tooMany() : answer(302, "", { location: `${panelOrigin === origin ? "" : panelOrigin}/panel/${token}` });
  };
}
const send = (response: ServerResponse, status: number, body: string | Buffer, headers: Record<string, string>): void => { response.writeHead(status, headers).end(body); };
