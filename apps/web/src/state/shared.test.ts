import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepShared, sharedCache } from "../worker/share.ts";
import { draftOf, drafts, newChat } from "./drafts.ts";
import { client, session, signOut } from "./session.ts";
import { sharedNotice, takeShared, watchShared } from "./shared.ts";
import { toasts } from "./toasts.ts";

const stored = new Map<string, string>();
let cached: Map<string, Map<string, Response>>;
let place: { search: string; hash: string; pathname: string };
/** Holds back the look into the cache until the test lets it go on. */
let hold: Promise<void> | undefined;

beforeEach(() => {
  stored.clear();
  cached = new Map();
  hold = undefined;
  place = { search: "", hash: "#/new", pathname: "/" };
  const open = async (name: string) => {
    const all = cached.get(name) ?? new Map<string, Response>();
    cached.set(name, all);
    return { put: async (address: string, response: Response) => void all.set(address, response), match: async (address: string) => { await hold; return all.get(address)?.clone(); } };
  };
  vi.stubGlobal("caches", { open, has: async (name: string) => cached.has(name), keys: async () => [...cached.keys()], delete: async (name: string) => cached.delete(name) });
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) });
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { serviceWorker: {} });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("location", place);
  vi.stubGlobal("history", { state: null, replaceState: () => { place.search = ""; } });
  vi.stubGlobal("fetch", async () => Response.json({ state: "signed-out", protocolVersion: 1 }));
  vi.spyOn(client, "close").mockReturnValue(undefined);
  session.set({ phase: "signed-in", notice: null });
  drafts.set({});
  toasts.set({ list: [] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The page that a phone opens after something was shared. */
async function shared(): Promise<void> {
  const form = new FormData();
  form.set("text", "https://x.example/a");
  place.search = `?shared=${await keepShared(form, Date.now())}`;
  watchShared();
}
const inBox = () => draftOf(drafts.get(), newChat).text;

it("gives what was shared to the person who was signed in here", async () => {
  await takeShared("u_ada");
  await shared();
  await takeShared("u_ada");
  expect(inBox()).toBe("https://x.example/a");
  expect(cached.has(sharedCache)).toBe(false);
});

it("gives it to nobody else, and deletes it before the next person counts as known", async () => {
  await takeShared("u_ada");
  await shared();
  await takeShared("u_ben");
  expect([inBox(), cached.has(sharedCache), stored.get("newharness.person")]).toEqual(["", false, "u_ben"]);
  expect(toasts.get().list).toEqual([]);
});

it("leaves nothing in the box or on the device when the person signs out while it is being taken", async () => {
  await takeShared("u_ada");
  await shared();
  let goOn = (): void => undefined;
  hold = new Promise((resolve) => { goOn = resolve; });
  const taking = takeShared("u_ada");
  await signOut();
  goOn();
  await taking;
  expect([inBox(), sharedNotice.get(), toasts.get().list.length]).toEqual(["", null, 0]);
  expect(stored.size).toBe(0);
  await expect.poll(() => cached.size).toBe(0);
});

it("gives nothing when the browser remembers nobody", async () => {
  vi.stubGlobal("localStorage", undefined);
  await takeShared("u_ada");
  await shared();
  await takeShared("u_ada");
  expect([inBox(), cached.has(sharedCache)]).toEqual(["", false]);
});
