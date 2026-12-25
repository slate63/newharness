import { join } from "node:path";
import { app, BrowserWindow, dialog, type Session, session, shell } from "electron";
import { isServer, isWebAddress, mayRequest, mayUse, type Origins, panelNamed, proxyRules } from "./session-rules.ts";
import { strings } from "./strings/en.ts";
import { askQuestion } from "./windows/open.ts";

const isMac = process.platform === "darwin";
/** Longer ones cannot be judged in a question. */
const longestAddress = 2000;

/** Makes the window that shows the server's own page. Whoever controls that page, or the way to it, gets no more than the server itself. */
export async function makePageWindow(origins: Origins, onPanel: (address: string) => void, onLost: (why: string) => Promise<void>): Promise<BrowserWindow> {
  const own = session.fromPartition("persist:server");
  await restrict(own, origins, onPanel);
  const window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 360, minHeight: 480, title: strings.app,
    webPreferences: {
      session: own, preload: join(app.getAppPath(), "dist", "page-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true,
      webviewTag: false, plugins: false, devTools: false, disableDialogs: true, navigateOnDragDrop: false, enableWebSQL: false,
      // Elsewhere than on macOS the engine would fetch dictionaries from its maker.
      spellcheck: isMac,
    },
  });
  guard(window, origins, onLost);
  return window;
}

/** Shows the server's page. When it cannot be reached, `onLost` hears of it. */
export async function openPage(window: BrowserWindow, origin: string): Promise<void> {
  // A failure is told by `did-fail-load`, which hears of a later one too.
  await window.loadURL(`${origin}/`).catch(() => undefined);
}

async function restrict(own: Session, origins: Origins, onPanel: (address: string) => void): Promise<void> {
  own.webRequest.onBeforeRequest(({ url, resourceType }, answer) => answer({ cancel: !mayRequest(origins, url, resourceType) }));
  own.webRequest.onHeadersReceived(({ url, resourceType, responseHeaders }, answer) => {
    if (resourceType === "mainFrame" && isServer(origins, url)) {
      const policies = Object.entries(responseHeaders ?? {}).filter(([name]) => name.toLowerCase() === "content-security-policy").flatMap(([, values]) => values);
      const named = panelNamed(policies.join(","));
      if (named !== undefined && named !== origins.server && named !== origins.panel) onPanel(named);
    }
    answer({});
  });
  own.setPermissionRequestHandler((_contents, permission, answer, { requestingUrl, isMainFrame }) => answer(mayUse(origins, permission, requestingUrl, isMainFrame)));
  own.setPermissionCheckHandler((_contents, permission, asker, { isMainFrame }) => mayUse(origins, permission, asker, isMainFrame));
  own.setDevicePermissionHandler(() => false);
  own.setSpellCheckerEnabled(isMac);
  // Without a path set here, Electron always asks where to save.
  own.on("will-download", (event, item) => { if (!item.getURLChain().every((each) => URL.canParse(each) && new URL(each).origin === origins.server)) event.preventDefault(); });
  await own.setProxy(proxyRules(origins));
}

function guard(window: BrowserWindow, origins: Origins, onLost: (why: string) => Promise<void>): void {
  const contents = window.webContents;
  let isAsking = false, isFailed = false;
  const gone = new AbortController();
  window.once("closed", () => gone.abort());
  /** One question at a time, so that a page cannot bury the person in them. */
  const offer = async (url: string): Promise<void> => {
    if (!isWebAddress(url) || url.length > longestAddress || isAsking || window.isDestroyed()) return;
    const { href } = new URL(url);
    isAsking = true;
    try {
      const { allow } = await askQuestion({ title: strings.outside, subject: href, kind: "text", yes: strings.open, no: strings.cancel }, gone.signal);
      if (allow) await shell.openExternal(href);
    } finally { isAsking = false; }
  };
  /** There is no page to go on with. */
  const askAgain = (why: string): void => {
    if (isFailed || window.isDestroyed()) return;
    isFailed = true;
    void onLost(why).finally(() => { isFailed = false; });
  };

  contents.setWindowOpenHandler(({ url }) => {
    void offer(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    if (isServer(origins, event.url)) return;
    event.preventDefault();
    void offer(event.url);
  });
  contents.on("will-redirect", (event) => {
    if (!event.isMainFrame || isServer(origins, event.url)) return;
    event.preventDefault();
    // A page that is there stays. Without one the window would be empty.
    if (!isServer(origins, contents.getURL())) askAgain(strings.sentAway(new URL(origins.server).host));
  });
  // The one address that a page can go to without anybody being asked. It is empty and reaches nothing, so the server's page comes back.
  contents.on("did-navigate", (_event, url) => { if (url.startsWith("about:")) void openPage(window, origins.server); });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  // Without an answer of ours the engine takes the first one it finds.
  contents.on("select-bluetooth-device", (event, _devices, answer) => { event.preventDefault(); answer(""); });
  app.on("select-client-certificate", (event, _contents, _url, _certificates, answer) => { event.preventDefault(); answer(); });

  // The page has unsaved text. Without this question the window could not be closed at all.
  contents.on("will-prevent-unload", (event) => {
    const leaves = dialog.showMessageBoxSync(window, { type: "question", noLink: true, message: strings.leave, detail: strings.leaveHelp, buttons: [strings.leaveNow, strings.stay], defaultId: 1, cancelId: 1 }) === 0;
    if (leaves) event.preventDefault();
  });
  contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    // -3: it was stopped, or something else was opened meanwhile.
    if (isMainFrame && code !== -3) askAgain([strings.away(new URL(origins.server).host), ...(isMac ? [strings.awayMac] : []), description].join("\n"));
  });
}
