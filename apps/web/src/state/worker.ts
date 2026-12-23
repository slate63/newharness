import { workerOffered } from "../protocol-client.ts";

/**
 * Starts the service worker, which keeps the app's own files so that the page opens quickly, and also without the server. Browsers allow it only
 * at a safe address; elsewhere everything comes from the server. A browser keeps a worker whose script is gone, so the page has to remove it.
 */
export async function startWorker(): Promise<void> {
  if (!globalThis.isSecureContext || !("serviceWorker" in navigator)) return;
  try {
    const offered = await workerOffered();
    if (offered) await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    if (offered !== false) return;
    await (await navigator.serviceWorker.getRegistration())?.unregister();
    await forgetKept();
  } catch {
    // A private window or a setting of the browser may forbid it. The page works without.
  }
}

/** Deletes everything the worker holds, whatever it is. */
export async function forgetKept(): Promise<void> {
  try {
    await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
  } catch {
    // There is no such storage at an address without https, and it may be forbidden.
  }
}
