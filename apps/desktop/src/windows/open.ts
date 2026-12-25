import { readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { BrowserWindow, nativeTheme, protocol, type Session, session } from "electron";
import { readAddress } from "../session-rules.ts";
import { strings } from "../strings/en.ts";
import { piecesOf } from "./codes.ts";
import type { AddressFacts, Answer, ConnectFacts, FolderAction, FolderChoice, FolderFacts, FolderState, KeyFacts, Question, WindowName } from "./shapes.ts";

/**
 * The windows in which the app itself asks the person. They are made from files packed with the app, in a session of their own that reaches nothing.
 * The page of the server cannot open, cover, read or answer them. What they show may still come from a server that lies, so it is only ever text.
 */
const scheme = "newharness-window";
const addressOf = (name: WindowName): string => `${scheme}://own/${name}.html`;
/** A window that just appeared takes no key and no click for this long, and as long again after each that came too early: it was meant for something else. */
const quiet = 500;
const longestStart = 20_000;
const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

let files = "", own: Session | undefined;

/** Before the engine starts. */
export const nameWindows = (): void => protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true } }]);

/** Once the engine has started. `folder` is where the build put the app. */
export async function prepareWindows(folder: string): Promise<void> {
  files = folder;
  // Without `persist:` nothing of it is kept.
  own = session.fromPartition("own-windows");
  own.protocol.handle(scheme, ({ url }) => {
    const { host, pathname } = new URL(url);
    const name = /^\/((?:assets\/)?[\w-]+\.(?:html|js|css))$/.exec(pathname)?.[1];
    if (host !== "own" || !name) return new Response(null, { status: 404 });
    try {
      return new Response(new Uint8Array(readFileSync(join(folder, "windows", name))), { headers: { "content-type": types[extname(name)] ?? "", "content-security-policy": policy, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
    } catch { return new Response(null, { status: 404 }); }
  });
  own.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !url.startsWith(`${scheme}://own/`) }));
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.setSpellCheckerEnabled(false);
  own.on("will-download", (event) => event.preventDefault());
  // The same proxy that does not exist as for the page, here without any exception.
  await own.setProxy({ mode: "fixed_servers", proxyRules: "http://nowhere.invalid:9", proxyBypassRules: "<-loopback>" });
}

type Options = {
  size: [width: number, height: number];
  facts: () => unknown;
  calls: Record<string, (value: unknown) => unknown>;
  /** It asks for a permission, so it stands above every other window. */
  isAsking: boolean;
  parent?: BrowserWindow | undefined;
};

function makeWindow(name: WindowName, { size: [width, height], facts, calls, isAsking, parent }: Options): BrowserWindow {
  if (!own) throw new Error("The app's own windows are not ready yet.");
  const window = new BrowserWindow({
    width, height, minWidth: Math.min(width, 420), minHeight: Math.min(height, 340), useContentSize: true, show: false, title: strings.app, autoHideMenuBar: true, center: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161616" : "#ffffff",
    maximizable: !isAsking, minimizable: !isAsking, fullscreenable: false, alwaysOnTop: isAsking, ...(parent && !parent.isDestroyed() ? { parent } : {}),
    webPreferences: {
      session: own, preload: join(files, "windows-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, webviewTag: false, plugins: false, devTools: false, disableDialogs: true, navigateOnDragDrop: false, spellcheck: false, enableWebSQL: false,
    },
  });
  const contents = window.webContents, address = addressOf(name);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("render-process-gone", () => window.destroy());
  // -3: it was stopped, as every way out of the window is.
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) window.destroy(); });
  // A window that never gets ready would keep all later questions waiting, and nobody could see it.
  const late = setTimeout(() => window.destroy(), longestStart);
  window.once("closed", () => clearTimeout(late));
  // Whether an answer counts by now, however it was given: a screen reader presses a button without any key or click.
  const isOpen = name === "address" ? () => true : guard(window);

  const answers = (channel: string, act: (value: unknown) => unknown): void => contents.ipc.handle(channel, ({ senderFrame }, value: unknown) => {
    if (!senderFrame || senderFrame.parent || senderFrame.url !== address) throw new Error("Only the window itself is answered.");
    return act(value);
  });
  answers("read", facts);
  answers("shown", () => { clearTimeout(late); if (!window.isVisible()) window.show(); });
  for (const [channel, act] of Object.entries(calls)) answers(channel, (value) => (isOpen() ? act(value) : undefined));
  void window.loadURL(address).catch(() => undefined);
  return window;
}

/** Holds back keys and clicks that were not meant for this window. Gives whether an answer counts by now. */
function guard(window: BrowserWindow): () => boolean {
  const contents = window.webContents, pressed = new Set<string>();
  let keysFrom = Infinity, clicksFrom = Infinity;
  window.on("show", () => { keysFrom = clicksFrom = performance.now() + quiet; });
  // A window can come to the front without anybody aiming, for example because the one above it closed.
  window.on("focus", () => {
    pressed.clear();
    keysFrom = Math.max(keysFrom, performance.now() + quiet);
    clicksFrom = Math.max(clicksFrom, performance.now() + quiet);
  });
  window.on("blur", () => pressed.clear());
  contents.on("before-input-event", (event, { type, code, isAutoRepeat }) => {
    const now = performance.now();
    if (type === "keyUp") {
      if (!pressed.delete(code)) event.preventDefault();
    } else if (now >= keysFrom && (!isAutoRepeat || pressed.has(code))) pressed.add(code);
    else {
      // Also a key that is held since before the window was there.
      event.preventDefault();
      keysFrom = Math.max(keysFrom, now + quiet);
      clicksFrom = Math.max(clicksFrom, now + quiet);
    }
  });
  contents.on("before-mouse-event", (event, { type }) => {
    if ((type !== "mouseDown" && type !== "mouseUp") || performance.now() >= clicksFrom) return;
    event.preventDefault();
    if (type === "mouseDown") clicksFrom = performance.now() + quiet;
  });
  return () => performance.now() >= clicksFrom;
}

/** Shows a window until the person answers. `take` gives the answer, or a problem in words. Closing the window gives undefined, and so does `signal`. */
function askOnce<T>(name: WindowName, options: Omit<Options, "calls">, take: (value: unknown) => { answer: T } | { problem: string }, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((done) => {
    const answer = (value: unknown): string | undefined => {
      const taken = take(value);
      if ("problem" in taken) return taken.problem;
      done(taken.answer);
      // After whoever waits has gone on, because the app ends with its last window.
      setImmediate(() => { if (!window.isDestroyed()) window.destroy(); });
      return undefined;
    };
    const window = makeWindow(name, { ...options, calls: { answer } });
    if (options.isAsking) closed = new Promise((gone) => { window.once("closed", () => gone(undefined)); });
    const withdraw = (): void => { done(undefined); window.destroy(); };
    signal?.addEventListener("abort", withdraw, { once: true });
    window.once("closed", () => { signal?.removeEventListener("abort", withdraw); done(undefined); });
  });
}

let before: Promise<unknown> = Promise.resolve();
/** When the last window that asked is gone from the screen. */
let closed: Promise<unknown> = Promise.resolve();
/** Only one permission is asked for at a time. The next one is a new window, with a wait of its own. */
function inTurn<T>(ask: () => Promise<T>): Promise<T> {
  const asked = before.then(ask);
  before = asked.catch(() => undefined).then(() => closed);
  return asked;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Asks where the server is. Undefined when the person closed the window. */
export const askAddress = (facts: AddressFacts = { address: "", problem: "" }, parent?: BrowserWindow): Promise<string | undefined> =>
  askOnce("address", { size: [480, 420], facts: () => facts, isAsking: false, parent }, (value) => {
    const answer = typeof value === "string" ? readAddress(value) : undefined;
    return answer === undefined ? { problem: strings.windows.badAddress } : { answer };
  });

/** Whether this computer is joined to the server. */
export const askConnect = async (facts: ConnectFacts, signal?: AbortSignal): Promise<boolean> =>
  (await inTurn(() => askOnce("connect", { size: [480, 320], facts: () => facts, isAsking: true }, (value) => ({ answer: value === true }), signal))) ?? false;

/** How a folder that the person chose in the system's dialog is linked. Undefined when it is not. */
export const askFolder = (path: string, signal?: AbortSignal): Promise<FolderChoice | undefined> => {
  const facts: FolderFacts = { path, name: basename(path).slice(0, 60) };
  return inTurn(async () => (await askOnce<FolderChoice | null>("folder", { size: [480, 420], facts: () => facts, isAsking: true }, (value) => {
    if (!isRecord(value) || typeof value.name !== "string" || (value.mode !== "ask" && value.mode !== "accept-edits")) return { answer: null };
    const name = value.name.trim();
    // The name goes to the server and stands in lists, so nothing in it may be unseen.
    return name && name.length <= 60 && piecesOf(name, true).every(({ isCode }) => !isCode) ? { answer: { name, mode: value.mode } } : { problem: strings.windows.badName };
  }, signal)) ?? undefined);
};

/** Asks for one permission. Everything but a clear yes is a no: closing the window, Escape, and `signal`, which takes the question back. */
export const askQuestion = async (question: Question, signal?: AbortSignal): Promise<Answer> => {
  // What is shown is what was asked, whatever happens to the object meanwhile.
  const facts = structuredClone(question);
  return (await inTurn(() => askOnce<Answer>("question", { size: [620, 460], facts: () => facts, isAsking: true }, (value) => {
    const allow = isRecord(value) && value.allow === true;
    return { answer: { allow, feedback: !allow && isRecord(value) && typeof value.feedback === "string" ? value.feedback.slice(0, 2000) : "" } };
  }, signal))) ?? { allow: false, feedback: "" };
};

let keys: BrowserWindow | undefined;
/** Lets the person choose the keys that open the small window. `choose` hears what they pressed, or "off", and gives what counts from then on. */
export function showKey(facts: () => KeyFacts, choose: (value: unknown) => KeyFacts, parent: BrowserWindow): void {
  if (keys) return keys.show();
  const window = makeWindow("key", {
    size: [480, 400], facts, isAsking: false, parent,
    calls: { answer: (value) => { if (value !== "done") return choose(value); setImmediate(() => { if (!window.isDestroyed()) window.close(); }); return undefined; } },
  });
  keys = window;
  window.once("closed", () => { keys = undefined; });
}

let list: { window: BrowserWindow; state: FolderState[]; act: (action: FolderAction) => void } | undefined;

/** Opens the list of linked folders, or brings it to the front. `act` hears what the person chose. */
export function showFolders(state: FolderState[], act: (action: FolderAction) => void): void {
  if (list) {
    list.act = act;
    updateFolders(state);
    list.window.show();
    return;
  }
  const window = makeWindow("folders", {
    size: [680, 520], isAsking: false, facts: () => list?.state ?? [],
    calls: { act: (value) => { const action = list && readAction(value, list.state); if (action) list?.act(action); } },
  });
  list = { window, state, act };
  window.once("closed", () => { list = undefined; });
}
/** Shows a new state where the list is open, and opens nothing. */
export function updateFolders(state: FolderState[]): void {
  if (!list) return;
  list.state = state;
  list.window.webContents.send("change", state);
}

/** Only what the list offers at this moment. */
function readAction(value: unknown, state: FolderState[]): FolderAction | undefined {
  if (!isRecord(value)) return undefined;
  if (value.do === "stopAll") return { do: "stopAll" };
  const folder = state.find(({ id }) => id === value.folderId);
  if (!folder) return undefined;
  const folderId = folder.id;
  switch (value.do) {
    case "pause": case "resume": case "remove": return { do: value.do, folderId };
    case "putBackTurn": return folder.canPutBackTurn ? { do: value.do, folderId } : undefined;
    case "putBackAll": return folder.canPutBackAll ? { do: value.do, folderId } : undefined;
    case "putBack": {
      const call = folder.calls.find(({ id }) => id === value.callId);
      return call?.canPutBack ? { do: value.do, folderId, callId: call.id } : undefined;
    }
    default: return undefined;
  }
}
