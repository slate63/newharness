import { assetsIn, isAsset, leftOver, ownCache, pageAddress, pageCache, soonOr, whatToDo } from "./keep.ts";
import { answerPush } from "./push.ts";
import { dropOld, dropShared, fromElsewhere, keepShared, sharedMark } from "./share.ts";

declare const self: ServiceWorkerGlobalScope;
/** Set by the build and different for each version of the app, so that a browser sees a new worker whenever the app has changed. */
declare const __BUILD__: string;

const own = ownCache(__BUILD__);
/** How long the server may take before the copy of the page is shown. */
const patience = 3_000;
const nothing = (): undefined => undefined;

// A new version takes over at once, without waiting for old pages to close, so that it can also replace a worker that fails.
self.addEventListener("install", (event) => {
  void self.skipWaiting();
  // The first visit loaded its files before there was a worker, so they are fetched here. It works without them too.
  event.waitUntil(soonOr(fetch(pageAddress, { cache: "no-cache" }).then(keepPage), patience));
});

self.addEventListener("activate", (event) => event.waitUntil(takeOver().catch(nothing)));
async function takeOver(): Promise<void> {
  await self.clients.claim();
  await Promise.all(leftOver(await caches.keys(), own).map((name) => caches.delete(name)));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  switch (whatToDo(new URL(request.url), request.method)) {
    case "asset": return event.respondWith(asset(request, (work) => event.waitUntil(work)));
    case "share": if (request.mode === "navigate" && request.destination === "document") event.respondWith(share(request)); return;
    case "page": if (request.mode === "navigate") {
      event.waitUntil(dropOld(Date.now()).catch(nothing));
      event.respondWith(page(request, (work) => event.waitUntil(work)));
    }
  }
});

answerPush();

type Later = (work: Promise<unknown>) => void;
/** Storage may be full or switched off. Then everything comes from the server, as without a worker. */
const kept = (address: string): Promise<Response | undefined> => caches.match(address, { ignoreVary: true }).catch(nothing);

/** The name of a file changes with its content, so a kept one is never out of date. */
async function asset(request: Request, later: Later): Promise<Response> {
  const copy = await kept(request.url);
  if (copy) return copy;
  const response = await fetch(request);
  if (isAsset(response)) later(put(request.url, response.clone()).catch(nothing));
  return response;
}
const put = async (address: string, response: Response): Promise<void> => (await caches.open(own)).put(address, response);

/** Keeps what was shared and opens the page that takes it. The server hears nothing of it. */
async function share(request: Request): Promise<Response> {
  const open = (mark: string) => Response.redirect(`/${mark}#/new`, 303);
  if (fromElsewhere(request, self.location.origin)) return open("");
  const id = await request.formData().then((form) => keepShared(form, Date.now())).catch(() => dropShared().catch(nothing));
  // Without room for it the page finds nothing under this mark, and says so.
  return open(`?${sharedMark}=${id ?? "none"}`);
}

/** The server comes first, so that a new version is seen at once. */
async function page(request: Request, later: Later): Promise<Response> {
  const asked = fetch(request);
  // Also when it comes too late for this time: the next one shall have it.
  later(asked.then((response) => keepPage(response.clone())).catch(nothing));
  const response = await soonOr(asked, patience);
  // These three say that the server behind a proxy, or behind its own network helper, does not answer.
  if (response && ![502, 503, 504].includes(response.status)) return response;
  return (await caches.match(pageAddress, { cacheName: pageCache }).catch(nothing)) ?? asked;
}

/** Keeps the page once every file it starts with is there, so that a copy never opens empty. */
async function keepPage(response: Response): Promise<void> {
  if (response.status !== 200 || response.redirected) return;
  const html = await response.text();
  const needed = assetsIn(html);
  if (!needed.length) return;
  await Promise.all(needed.map(keepAsset));
  // Made anew, because the answer itself remembers the address it was asked with. Its headers hold the content policy.
  await (await caches.open(pageCache)).put(pageAddress, new Response(html, { headers: response.headers }));
}
/** In the cache of this version, also when an older one has it, because the older one will go. */
async function keepAsset(address: string): Promise<void> {
  if (await (await caches.open(own)).match(address, { ignoreVary: true })) return;
  const response = (await kept(address)) ?? await fetch(address);
  if (!isAsset(response)) throw new Error(`No file at ${address}`);
  await put(address, response);
}
