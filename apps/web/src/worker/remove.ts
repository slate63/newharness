declare const self: ServiceWorkerGlobalScope;

/**
 * Takes the place of a worker that keeps the page from loading, and leaves none. It is built with `--mode remove` to the worker's
 * own address, for a release that has to repair one. A browser fetches it by itself at the next visit. It answers no request.
 */
self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(leave()));

async function leave(): Promise<void> {
  // Storage that fails must not keep the worker here.
  await caches.keys().then((names) => Promise.all(names.map((name) => caches.delete(name)))).catch(() => undefined);
  await self.registration.unregister();
}

export {};
