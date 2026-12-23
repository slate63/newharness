import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Entry = { state: unknown; href: string };
/** A browser's history as far as it matters here: going somewhere takes a moment, adding an entry does not. */
class FakeBrowser extends EventTarget {
  entries: Entry[] = [{ state: null, href: "#/c/a" }];
  at = 0;
  narrow = Object.assign(new EventTarget(), { matches: true });
  history = {
    current: (): Entry => this.entries[this.at] as Entry,
    pushState: (state: unknown) => this.#add({ state, href: this.href }),
    replaceState: (state: unknown) => { this.history.current().state = state; },
    go: (by: number) => { setTimeout(() => this.move(by), 5); },
  };
  get href(): string { return this.history.current().href; }
  #add(entry: Entry): void {
    this.entries = [...this.entries.slice(0, this.at + 1), entry];
    this.at += 1;
  }
  move(by: number): void {
    if (!this.entries[this.at + by]) return;
    this.at += by;
    this.dispatchEvent(new Event("popstate"));
  }
  /** What a link does. */
  follow(href: string): void {
    if (href === this.href) this.history.current().state = null;
    else this.#add({ state: null, href });
    this.dispatchEvent(new Event("popstate"));
  }
}

let browser: FakeBrowser;
let layers: typeof import("./layers.ts");
const settle = () => vi.advanceTimersByTimeAsync(100);
const back = async () => { browser.move(-1); await settle(); };
/** A layer as the page makes them: closing it, in whatever way, also ends it. */
function show() {
  const layer = { open: true, close: () => { layer.open = false; end(); } };
  const end = layers.openLayer(() => layer.close());
  return layer;
}

/** A page that has just been loaded, at the place where the browser's history is. */
async function load(from?: FakeBrowser): Promise<void> {
  browser = Object.assign(new FakeBrowser(), from && { entries: from.entries, at: from.at });
  vi.stubGlobal("history", new Proxy(browser.history, { get: (all, name) => (name === "state" ? all.current().state : all[name as keyof typeof all]) }));
  vi.stubGlobal("location", { get href() { return browser.href; } });
  vi.stubGlobal("matchMedia", () => browser.narrow);
  vi.stubGlobal("addEventListener", browser.addEventListener.bind(browser));
  vi.resetModules();
  layers = await import("./layers.ts");
  layers.followBack();
}
beforeEach(async () => { vi.useFakeTimers(); await load(); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("Back closes the layer on top, then the one below it, and only then leaves the screen", async () => {
  browser.follow("#/c/b");
  const [panel, dialog] = [show(), show()];
  await back();
  expect([panel.open, dialog.open, browser.href]).toEqual([true, false, "#/c/b"]);
  await back();
  expect([panel.open, browser.href]).toEqual([false, "#/c/b"]);
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("writes nothing into the history while nothing lies over the screen", async () => {
  // A browser that is told to go on in that very moment can come back to the address before.
  browser.follow("#/c/b");
  await settle();
  await back();
  expect(browser.entries.map(({ state }) => state)).toEqual([null, null]);
  browser.follow("#/c/c");
  show();
  expect(browser.entries.map(({ state }) => state)).toEqual([null, { layers: 0 }, { layers: 1 }]);
});

it("a layer closed in another way leaves no step behind", async () => {
  browser.follow("#/c/b");
  show().close();
  await settle();
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("one layer that takes the place of another keeps its step", async () => {
  browser.follow("#/c/b");
  show().close();
  const second = show();
  await settle();
  expect(browser.entries).toHaveLength(3);
  await back();
  expect([second.open, browser.href]).toEqual([false, "#/c/b"]);
});

it("the step of a layer whose link led elsewhere is passed over on the way back", async () => {
  const [below, drawer] = [show(), show()];
  browser.follow("#/c/b");
  drawer.close();
  below.close();
  await settle();
  expect(browser.href).toBe("#/c/b");
  await back();
  expect([browser.href, browser.at]).toEqual(["#/c/a", 0]);
});

it("a link to the address that is already open leaves no step behind", async () => {
  browser.follow("#/c/b");
  const drawer = show();
  drawer.close();
  browser.follow("#/c/b");
  await settle();
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("a layer that stays open when Back asks it to close gets its step again", async () => {
  browser.follow("#/c/b");
  let asked = 0;
  layers.openLayer(() => { asked += 1; });
  await back();
  await back();
  expect([asked, browser.href]).toEqual([2, "#/c/b"]);
});

it("a layer that is still open on the next screen closes there", async () => {
  const dialog = show();
  browser.follow("#/c/b");
  await settle();
  expect(dialog.open).toBe(true);
  await back();
  expect([dialog.open, browser.href]).toEqual([false, "#/c/b"]);
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("a layer opened while the step of another is being taken back is not closed by that", async () => {
  show().close();
  await vi.advanceTimersByTimeAsync(2);
  const second = show();
  await settle();
  expect(second.open).toBe(true);
  await back();
  expect([second.open, browser.at]).toEqual([false, 0]);
});

it("a new address waits until the step of a closed layer is taken back", async () => {
  show().close();
  await vi.advanceTimersByTimeAsync(2);
  layers.whenSettled(() => browser.follow("#/c/b"));
  expect(browser.href).toBe("#/c/a");
  await settle();
  expect(browser.href).toBe("#/c/b");
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("steps left by a page that was reloaded are taken back", async () => {
  browser.follow("#/c/b");
  show();
  show();
  await load(browser);
  await settle();
  expect(browser.at).toBe(1);
  await back();
  expect(browser.href).toBe("#/c/a");
});

it("a wide window has no steps for layers, and one that becomes narrow gets them", async () => {
  browser.narrow.matches = false;
  browser.follow("#/c/b");
  const dialog = show();
  await settle();
  expect(browser.entries).toHaveLength(2);
  browser.narrow.matches = true;
  browser.narrow.dispatchEvent(new Event("change"));
  await settle();
  await back();
  expect([dialog.open, browser.href]).toEqual([false, "#/c/b"]);
});
