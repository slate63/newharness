import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workerOffered } from "../protocol-client.ts";
import { forgetKept, startWorker } from "./worker.ts";

const register = vi.fn(async (..._given: unknown[]) => undefined);
const unregister = vi.fn(async () => true);
const deleted: string[] = [];
let kept: string[];

/** A browser with a worker and two caches. The server answers the question for the worker's script with this. */
function browser(answer: () => Response): ReturnType<typeof vi.fn> {
  const fetch = vi.fn(async (..._given: unknown[]) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const script = (status: number, type = "text/javascript; charset=utf-8") => () => new Response(null, { status, headers: { "content-type": type } });

beforeEach(() => {
  kept = ["page", "assets-1"];
  deleted.length = 0;
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { serviceWorker: { register, getRegistration: async () => ({ unregister }) } });
  vi.stubGlobal("caches", { keys: async () => kept, delete: async (name: string) => { deleted.push(name); return true; } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("starts the worker when the server has one, and lets no copy of the script stand in for it", async () => {
  const fetch = browser(script(200));
  await startWorker();
  expect(fetch.mock.calls).toEqual([["/sw.js", expect.objectContaining({ method: "HEAD", cache: "no-store" })]]);
  expect(register.mock.calls).toEqual([["/sw.js", { updateViaCache: "none" }]]);
  expect(unregister).not.toHaveBeenCalled();
  expect(deleted).toEqual([]);
});

it("removes the worker and its copies when the server has none any more", async () => {
  browser(script(404));
  await startWorker();
  expect(register).not.toHaveBeenCalled();
  expect(unregister).toHaveBeenCalledOnce();
  expect(deleted).toEqual(["page", "assets-1"]);
});

it.each([
  ["503", script(503)], ["500", script(500)], ["403", script(403)],
  ["the page of a proxy in place of the script", script(200, "text/html; charset=utf-8")],
  ["no answer", () => { throw new TypeError("Failed to fetch"); }],
])("changes nothing at %s", async (_name, answer) => {
  browser(answer);
  expect(await workerOffered()).toBeNull();
  await startWorker();
  expect(register).not.toHaveBeenCalled();
  expect(unregister).not.toHaveBeenCalled();
  expect(deleted).toEqual([]);
});

it("asks for nothing where a browser allows no worker", async () => {
  const fetch = browser(script(200));
  vi.stubGlobal("isSecureContext", false);
  await startWorker();
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", {});
  await startWorker();
  expect(fetch).not.toHaveBeenCalled();
});

it("troubles nobody when the browser refuses the worker or its storage", async () => {
  browser(script(200));
  register.mockRejectedValueOnce(new DOMException("no", "SecurityError"));
  await expect(startWorker()).resolves.toBeUndefined();
  vi.stubGlobal("caches", { keys: async () => { throw new DOMException("no", "SecurityError"); } });
  await expect(forgetKept()).resolves.toBeUndefined();
  vi.stubGlobal("caches", undefined);
  await expect(forgetKept()).resolves.toBeUndefined();
});
