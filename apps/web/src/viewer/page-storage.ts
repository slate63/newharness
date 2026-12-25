import type { EntryChange, FrameMessage } from "../panel/frame-message.ts";

/**
 * Stands at the beginning of a model's page. A page without an origin has no `localStorage`, and models write it all the same, so this takes its place:
 * what was kept is there before the page's first script runs, and what changes is told to the page around the frame, which has it kept.
 * It guards nothing: the page's own script can say the same. What is kept, and for which item, is decided outside.
 * It is one classic file, because it has to run before the page's own. All is inside a function, so that the page's own script meets no names of ours.
 */
(() => {
  type Given = { values: [string, string][]; revision: number; keeps: boolean };
  const file = document.currentScript, data = file?.previousElementSibling;
  const { values, revision, keeps } = JSON.parse(data?.textContent ?? "") as Given;
  // The page finds itself as it was written.
  data?.remove();
  file?.remove();

  /** As the server checks them again. */
  const most = { names: 100, name: 200, value: 100_000, together: 256_000 };
  const gatherFor = 500;
  /** What goes in one message. */
  const mostChanges = 200;

  /** Works like the browser's own, also when it is used as an object. */
  function storage(kept: Map<string, string>, changed: (name: string, value: string | null) => void): Storage {
    let size = 0;
    for (const [name, value] of kept) size += name.length + value.length;
    const take = (name: string): void => {
      const before = kept.get(name);
      if (before === undefined) return;
      kept.delete(name);
      size -= name.length + before.length;
      changed(name, null);
    };
    const put = (name: string, value: string): void => {
      const before = kept.get(name);
      if (before === value) return;
      const next = size + value.length - (before === undefined ? -name.length : before.length);
      if (name.length > most.name || value.length > most.value || next > most.together || (before === undefined && kept.size >= most.names)) {
        throw new DOMException(`Failed to execute 'setItem' on 'Storage': Setting the value of '${name.slice(0, most.name)}' exceeded the quota.`, "QuotaExceededError");
      }
      kept.set(name, value);
      size = next;
      changed(name, value);
    };
    const methods: Record<string, (...given: unknown[]) => unknown> = {
      getItem: (name) => kept.get(String(name)) ?? null,
      setItem: (name, value) => { put(String(name), String(value)); },
      removeItem: (name) => { take(String(name)); },
      clear: () => { for (const name of [...kept.keys()]) take(name); },
      key: (at) => [...kept.keys()][Math.trunc(Number(at)) || 0] ?? null,
    };
    const target = Object.create(Object.create(Storage.prototype, {
      ...Object.fromEntries(Object.entries(methods).map(([name, value]) => [name, { value, configurable: true, writable: true }])),
      length: { get: () => kept.size, configurable: true },
    }) as object) as object;
    /** Names such as `length` and `__proto__` lead to what every object has, as in the browser's own. `getItem` finds them. */
    const isEntry = (name: string | symbol): name is string => typeof name === "string" && !(name in target) && kept.has(name);
    return new Proxy(target, {
      get: (_target, name) => (isEntry(name) ? kept.get(name) : (Reflect.get(target, name) as unknown)),
      set: (_target, name, value: unknown) => { if (typeof name === "symbol") return Reflect.set(target, name, value); put(name, String(value)); return true; },
      has: (_target, name) => isEntry(name) || name in target,
      deleteProperty: (_target, name) => { if (isEntry(name)) take(name); return true; },
      defineProperty: (_target, name, { value }) => { if (typeof name === "symbol") return false; put(name, String(value)); return true; },
      ownKeys: () => [...kept.keys()].filter(isEntry),
      getOwnPropertyDescriptor: (_target, name) => (isEntry(name) ? { value: kept.get(name), writable: true, enumerable: true, configurable: true } : undefined),
      preventExtensions: () => false,
    }) as Storage;
  }

  const say = (message: FrameMessage): void => { parent.postMessage(message, "*"); };
  const waiting = new Map<string, string | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function send(): void {
    clearTimeout(timer);
    timer = undefined;
    const changes: EntryChange[] = [...waiting];
    waiting.clear();
    for (let at = 0; at < changes.length; at += mostChanges) say({ type: "save", changes: changes.slice(at, at + mostChanges) });
  }
  const kept = new Map(values);
  const local = storage(kept, (name, value) => {
    if (!keeps) return;
    // The newest stands last, as it was entered.
    waiting.delete(name);
    waiting.set(name, value);
    timer ??= setTimeout(send, gatherFor);
  });
  const session = storage(new Map(), () => undefined);
  for (const [name, value] of Object.entries({ localStorage: local, sessionStorage: session })) Object.defineProperty(window, name, { get: () => value, configurable: true, enumerable: true });
  // The person goes on outside, perhaps to close the item. Then nothing may still wait here.
  addEventListener("blur", () => { if (timer !== undefined) send(); });
  addEventListener("pagehide", () => { if (timer !== undefined) send(); });

  /** The same item is open elsewhere, and something was entered there. */
  addEventListener("message", (event: MessageEvent<unknown>) => {
    const news = event.data as { type?: unknown; changes?: unknown } | null;
    if (event.source !== parent || news?.type !== "data" || !Array.isArray(news.changes)) return;
    event.stopImmediatePropagation();
    for (const [name, value] of news.changes as EntryChange[]) {
      const before = kept.get(name) ?? null;
      // What was entered here a moment ago is later, and on its way.
      if (waiting.has(name) || before === value) continue;
      if (value === null) local.removeItem(name); else local.setItem(name, value);
      waiting.delete(name);
      const told = new StorageEvent("storage", { key: name, oldValue: before, newValue: value, url: location.href });
      Object.defineProperty(told, "storageArea", { value: local });
      dispatchEvent(told);
    }
  });
  say({ type: "stored", revision });
})();
