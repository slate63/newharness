/** What the service worker answers itself, and what it may keep: files of the app that are the same for everybody, never an answer about a person. */

import { sharedCache } from "./share.ts";

export type Doing = "asset" | "page" | "share" | "leave";

/** The one address the page is kept under, whatever stood behind the address it was asked with. */
export const pageAddress = "/index.html";
export const pageCache = "page";
/** Each version of the app has a cache of its own. */
export const ownCache = (build: string): string => `assets-${build}`;

/** One folder deep, as the build makes them, so that no address leads out of the folder. */
const assetPath = /^\/assets\/[\w.-]+$/;

/** Only what is named here is answered by the worker. All else goes to the server as if there were none. */
export function whatToDo(url: URL, method: string): Doing {
  if (method === "POST" && url.pathname === "/share") return "share";
  if (method !== "GET") return "leave";
  if (url.pathname === "/" || url.pathname === pageAddress) return "page";
  return assetPath.test(url.pathname) && !url.search ? "asset" : "leave";
}

/** A proxy in front of the server may answer with a page of its own, and a file that is gone with an error. */
export const isAsset = (response: Response): boolean =>
  response.status === 200 && !response.redirected && !(response.headers.get("content-type") ?? "text/html").startsWith("text/html");

/** The files a page cannot start without. A page that names none is not the app's. */
export const assetsIn = (html: string): string[] => [...html.matchAll(/(?:src|href)="(\/assets\/[^"]*)"/g)].map(([, path]) => path as string).filter((path) => assetPath.test(path));

/** The caches to delete: all but the page's, what was shared and waits, this version's and that of the version before, which a page left open may still use. `names` begin with the oldest. */
export function leftOver(names: string[], own: string): string[] {
  const before = names.findLast((name) => name.startsWith(ownCache("")) && name !== own);
  return names.filter((name) => name !== pageCache && name !== sharedCache && name !== own && name !== before);
}

/** What was promised, or nothing when it fails or takes longer than this. */
export function soonOr<T>(promised: Promise<T>, milliseconds: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds, undefined);
    promised.then(resolve, () => resolve(undefined)).finally(() => clearTimeout(timer));
  });
}
