/**
 * Stands first in every page of a preview and lets the page work below an address that is not its own: its files are answered at `/preview/<token>/…`,
 * while the page believes that it stands at `/`. It also says what goes wrong in the page, because nobody sees the frame's console.
 * It guards nothing: the page's own script can undo all of it, and what the page may reach is decided by the headers of the answer.
 * It is one file that needs no other. All is inside a function, so that the page's own script meets no names of ours but `__nhPreview`.
 */
(() => {
  type Entry = { level: "error" | "warning" | "info"; text: string };
  type Message = { nh: "preview"; entries?: Entry[]; text?: string; path?: string };

  // Opened by itself, the page would stand without the warning above it and without the frame's limits.
  if (window.top === window) {
    window.stop();
    document.documentElement.replaceChildren(document.createElement("body"));
    document.body.textContent = "Open this from the workspace.";
    return;
  }

  /** `/preview/<token>`, with `/~<port>` for another port. Empty at an address of its own. */
  const prefix = /^\/preview\/[^/]+(?:\/~\d+)?(?=\/|$)/.exec(location.pathname)?.[0] ?? "";
  const top = /^\/[^/]+\/[^/]+/.exec(prefix)?.[0] ?? "";
  /** `/~<port>` for a page of another port, which its path alone would not tell from one of the first. */
  const beside = prefix.slice(top.length);
  const { host, origin } = location;
  /** Where the page stands when the server was led there from the address that was asked for. */
  const led = document.currentScript?.getAttribute("data-at") ?? "";
  const isUnder = (path: string): boolean => prefix === "" || path === top || path.startsWith(`${top}/`) || path.startsWith("/panel-lib/");
  const without = (path: string): string => (prefix !== "" && (path === prefix || path.startsWith(`${prefix}/`)) ? path.slice(prefix.length) || "/" : path);

  /** An address as the page means it, made to fit. One that is relative, or leads to another host, stays as it is. */
  function fit(address: string): string {
    const text = address.trim();
    if (/^\/(?![/\\])/.test(text)) return isUnder(text) ? address : prefix + text;
    if (!/^(?:https?|wss?):/i.test(text)) return address;
    try {
      const url = new URL(text);
      if (url.host !== host || isUnder(url.pathname)) return address;
      url.pathname = prefix + url.pathname;
      return url.href;
    } catch { return address; }
  }
  const fitSet = (value: string): string => value.replace(/(^\s*|,\s+)(\/(?![/\\])[^\s,]+)/g, (_all, lead: string, address: string) => lead + fit(address));
  /** Where the page stands, as it knows it itself. */
  const own = (): string => without(location.pathname) + location.search;

  // ---- What is said to the interface. It reads at most 50 messages a second, so what happens together goes together.
  const page = window.parent;
  const send = (message: Omit<Message, "nh">): void => page.postMessage({ nh: "preview", ...message } satisfies Message, "*");
  // The address is a permission, and nobody needs it to read an error.
  const clean = (text: string): string => (prefix === "" ? text : text.replaceAll(origin + top, "").replaceAll(top, ""));
  const mostWaiting = 50;
  let waiting: Entry[] = [];
  let timer = 0;
  function report(level: Entry["level"], text: string): void {
    if (waiting.length < mostWaiting) waiting.push({ level, text: clean(text).slice(0, 2000) });
    timer ||= window.setTimeout(() => {
      timer = 0;
      const entries = waiting;
      waiting = [];
      send({ entries });
    }, 200);
  }
  /** What a page throws or logs can be anything, also something that fails when it is read. */
  function wordsOf(value: unknown): string {
    try {
      if (value instanceof Error) return value.stack?.includes(value.message) ? value.stack : `${value.name}: ${value.message}\n${value.stack ?? ""}`.trim();
      return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
    } catch { return "(something that cannot be shown)"; }
  }
  window.addEventListener("error", (event: Event) => {
    if (event instanceof ErrorEvent) {
      const place = event.filename ? `\n${event.filename}:${event.lineno}:${event.colno}` : "";
      report("error", event.error instanceof Error ? wordsOf(event.error) : event.message + place);
      return;
    }
    const { target } = event;
    if (!(target instanceof Element)) return;
    const address = target.getAttribute("src") ?? target.getAttribute("href") ?? "";
    report("error", `Could not load ${target.localName} ${address}`);
  }, true);
  window.addEventListener("unhandledrejection", (event) => report("error", `Unhandled rejection: ${wordsOf(event.reason)}`));
  const logError = console.error.bind(console);
  console.error = (...values: unknown[]): void => {
    report("error", values.map(wordsOf).join(" "));
    logError(...values);
  };

  let saidPath = "";
  function sayPath(): void {
    const path = beside + own() + location.hash;
    if (path === saidPath) return;
    saidPath = path;
    send({ path: path.slice(0, 2000) });
  }
  let saidText = "";
  let textTimer = 0;
  /** The words that can be seen, some time after the page last changed. */
  function sayTextSoon(): void {
    textTimer ||= window.setTimeout(() => {
      textTimer = 0;
      const text = clean(document.body?.innerText ?? "").slice(-20_000);
      if (text === saidText) return;
      saidText = text;
      send({ text });
    }, 1000);
  }

  // ---- The page's own address.
  const { history } = window;
  const change = { pushState: history.pushState.bind(history), replaceState: history.replaceState.bind(history) };
  /** An address for the history is one the page knows: without the prefix, and relative to where the page stands rather than to its base. */
  function shown(address: string | URL): string {
    const text = String(address);
    const url = new URL(text, /^[?#]/.test(text) ? location.href : document.baseURI);
    return url.host === host ? without(url.pathname) + url.search + url.hash : text;
  }
  for (const name of ["pushState", "replaceState"] as const) {
    history[name] = (state: unknown, unused: string, address?: string | URL | null): void => {
      if (address === undefined || address === null) change[name](state, unused);
      else change[name](state, unused, shown(address));
      sayPath();
    };
  }
  if (prefix !== "") {
    // Where a browser does not allow it, the page sees its longer address, and most pages work all the same.
    try { change.replaceState(history.state, "", led.includes("#") ? led : (led || own()) + location.hash); } catch { /* it stays */ }
  }
  window.addEventListener("popstate", sayPath);
  window.addEventListener("hashchange", sayPath);

  /** Goes where the page wants to go. What the browser shows as its address is not where its files are answered. */
  function go(address: unknown, how: "assign" | "replace"): void {
    const text = String(address).trim();
    if (text.startsWith("#")) {
      if (how === "assign") location.hash = text;
      else history.replaceState(history.state, "", text);
      return;
    }
    const wanted = text.startsWith("?") ? without(location.pathname) + text : text;
    location[how](new URL(fit(wanted), document.baseURI).href);
  }
  const moves = {
    reload: (): void => location.replace(prefix + own() + location.hash),
    assign: (address: unknown): void => go(address, "assign"),
    replace: (address: unknown): void => go(address, "replace"),
    set href(address: unknown) { go(address, "assign"); },
  };
  Object.defineProperty(window, "__nhPreview", { value: Object.freeze(moves) });

  // Because of the base, a link to a place in the page would otherwise load the page's folder.
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const address = link?.getAttribute("href")?.trim() ?? "";
    if (!address.startsWith("#")) return;
    event.preventDefault();
    if (address === "#") window.scrollTo(0, 0);
    location.hash = address;
  });
  // A form without an address is sent to the one that is shown, which answers nothing.
  window.addEventListener("submit", ({ target }) => {
    if (target instanceof HTMLFormElement && !target.getAttribute("action")) target.setAttribute("action", prefix + own());
  }, true);

  // ---- What the page asks for.
  const ask = window.fetch.bind(window);
  /** The page's origin is opaque, so every request goes to another origin: with a sign-in, or only to the same origin, the browser would refuse all. */
  const limits = (init: RequestInit | undefined): RequestInit => ({ ...init, credentials: "omit", ...(init?.mode === "same-origin" && { mode: "cors" }) });
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!(input instanceof Request)) return ask(fit(String(input)), limits(init));
    const address = fit(input.url);
    if (address === input.url && input.mode !== "same-origin") return ask(input, limits(init));
    const { method, headers, signal, cache, redirect, referrerPolicy, integrity, keepalive } = input;
    // Its body is read whole, because a browser sends one in pieces only over a newer connection.
    const body = method === "GET" || method === "HEAD" ? undefined : await input.blob();
    return ask(address, limits({ method, headers, signal, cache, redirect, referrerPolicy, integrity, keepalive, ...(body?.size && { body }), ...init }));
  };

  const requests = XMLHttpRequest.prototype;
  const open = requests.open as (this: XMLHttpRequest, ...all: unknown[]) => void;
  requests.open = function (this: XMLHttpRequest, method: string, address: string | URL, ...rest: unknown[]): void {
    open.call(this, method, fit(String(address)), ...rest);
  };
  Object.defineProperty(requests, "withCredentials", { configurable: true, get: () => false, set() { /* It stays off. */ } });

  window.WebSocket = class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) { super(fit(String(address)), protocols); }
  };
  window.EventSource = class extends EventSource {
    constructor(address: string | URL) { super(fit(String(address))); }
  };
  /** A worker has to come from the page's own origin, which no address has. So a small one of ours is started, and it loads the page's. */
  window.Worker = class extends Worker {
    constructor(address: string | URL, options?: WorkerOptions) {
      const url = new URL(fit(String(address)), document.baseURI).href;
      if (!/^https?:/.test(url)) { super(url, options); return; }
      const source = options?.type === "module" ? `import ${JSON.stringify(url)};` : `importScripts(${JSON.stringify(url)});`;
      super(URL.createObjectURL(new Blob([source], { type: "text/javascript" })), options);
    }
  };

  // ---- What the page sets on its elements.
  const plain = new Set(["src", "href", "action", "formaction", "poster"]);
  function fitted(element: Element, name: string, value: string): string {
    const key = name.toLowerCase();
    if (plain.has(key) || (key === "data" && element instanceof HTMLObjectElement)) return fit(value);
    return key === "srcset" || key === "imagesrcset" ? fitSet(value) : value;
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
    setAttribute.call(this, name, fitted(this, String(name), String(value)));
  };
  /** A page finds its own addresses as it wrote them: what starts a page often compares them, or looks up by them what has been loaded. */
  const getAttribute = Element.prototype.getAttribute;
  Element.prototype.getAttribute = function (this: Element, name: string): string | null {
    const value = getAttribute.call(this, name);
    if (value === null || prefix === "") return value;
    const key = String(name).toLowerCase();
    if (plain.has(key) || (key === "data" && this instanceof HTMLObjectElement)) return without(value);
    return key === "srcset" || key === "imagesrcset" ? value.replaceAll(`${prefix}/`, "/") : value;
  };
  const properties: [prototype: object, ...names: string[]][] = [
    [HTMLImageElement.prototype, "src", "srcset"], [HTMLScriptElement.prototype, "src"], [HTMLLinkElement.prototype, "href", "imageSrcset"], [HTMLAnchorElement.prototype, "href"], [HTMLAreaElement.prototype, "href"],
    [HTMLSourceElement.prototype, "src", "srcset"], [HTMLMediaElement.prototype, "src"], [HTMLVideoElement.prototype, "poster"], [HTMLTrackElement.prototype, "src"], [HTMLEmbedElement.prototype, "src"],
    [HTMLObjectElement.prototype, "data"], [HTMLFormElement.prototype, "action"], [HTMLInputElement.prototype, "src", "formAction"], [HTMLButtonElement.prototype, "formAction"],
  ];
  for (const [prototype, ...names] of properties) {
    for (const name of names) {
      const found = Object.getOwnPropertyDescriptor(prototype, name);
      const set = found?.set;
      if (!found || !set) continue;
      Object.defineProperty(prototype, name, { ...found, set(this: Element, value: unknown) { set.call(this, fitted(this, name, String(value))); } });
    }
  }
  /** What came in as markup, such as by `innerHTML`, passed none of the above. */
  const named = "[src],[href],[action],[formaction],[poster],[srcset],[imagesrcset],object[data]";
  function fitAll(element: Element): void {
    for (const each of [...(element.matches(named) ? [element] : []), ...element.querySelectorAll(named)]) {
      for (const { name, value } of [...each.attributes]) {
        const next = fitted(each, name, value);
        if (next !== value) setAttribute.call(each, name, next);
      }
    }
  }
  /** Development servers put their styles into the page by script. The text is changed where it stands, because the page may hold on to it. */
  function fitStyle(style: Node | null): void {
    if (!(style instanceof HTMLStyleElement)) return;
    for (const node of style.childNodes) {
      if (!(node instanceof Text)) continue;
      const next = node.data.replace(/(url\(\s*["']?|@import\s+["'])(\/(?![/\\])[^"')\s]*)/gi, (_all, lead: string, address: string) => lead + fit(address));
      if (next !== node.data) node.data = next;
    }
  }
  new MutationObserver((records) => {
    for (const { addedNodes, target } of records) {
      fitStyle(target instanceof Text ? target.parentNode : target);
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        fitAll(node);
        for (const style of [node, ...node.querySelectorAll("style")]) fitStyle(style);
      }
    }
    sayTextSoon();
  }).observe(document, { childList: true, subtree: true, characterData: true });

  // ---- What the page keeps. An opaque origin has no storage, and asking for it throws. It is kept until the page is loaded anew.
  function memory(): Storage {
    const kept = new Map<string, string>();
    const methods = {
      get length(): number { return kept.size; },
      key: (at: number): string | null => [...kept.keys()][at] ?? null,
      getItem: (name: string): string | null => kept.get(String(name)) ?? null,
      setItem: (name: string, value: string): void => { kept.set(String(name), String(value)); },
      removeItem: (name: string): void => { kept.delete(String(name)); },
      clear: (): void => kept.clear(),
    };
    // Pages also write `localStorage.name = value`.
    return new Proxy<Storage>(methods, {
      get: (target, name) => (typeof name === "symbol" || Object.hasOwn(target, name) ? Reflect.get(target, name) as unknown : kept.get(name)),
      set: (target, name, value) => { if (typeof name === "string" && !Object.hasOwn(target, name)) kept.set(name, String(value)); return true; },
      has: (target, name) => Object.hasOwn(target, name) || (typeof name === "string" && kept.has(name)),
      deleteProperty: (_target, name) => { if (typeof name === "string") kept.delete(name); return true; },
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: (_target, name) => (typeof name === "string" && kept.has(name) ? { configurable: true, enumerable: true, writable: true, value: kept.get(name) } : undefined),
    });
  }
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { configurable: true, value: memory() });
  const cookies = new Map<string, string>();
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => [...cookies].map(([name, value]) => (name ? `${name}=${value}` : value)).join("; "),
    set: (written: unknown) => {
      const [pair = "", ...parts] = String(written).split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, Math.max(at, 0)).trim();
      const part = (wanted: string): string | undefined => parts.map((each) => each.trim()).find((each) => each.toLowerCase().startsWith(`${wanted}=`))?.slice(wanted.length + 1);
      const age = part("max-age");
      const until = Date.parse(part("expires") ?? "");
      if (age !== undefined ? Number(age) <= 0 : until <= Date.now()) cookies.delete(name);
      else cookies.set(name, pair.slice(at + 1).trim());
    },
  });

  window.addEventListener("load", () => { sayPath(); sayTextSoon(); });
})();
