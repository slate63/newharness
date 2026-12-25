import { app, BrowserWindow, dialog, type MessageBoxOptions, type Session, session, shell } from "electron";
import { isServer, isWebAddress, mayRequest, mayUse, type Origins, panelNamed, proxyRules } from "./session-rules.ts";
import { strings } from "./strings/en.ts";

const isMac = process.platform === "darwin";
/** Longer ones cannot be judged in a question. */
const longestAddress = 2000;

/** Makes the window that shows the server's own page. Whoever controls that page, or the way to it, gets no more than the server itself. */
export async function makePageWindow(origins: Origins, onPanel: (address: string) => void): Promise<BrowserWindow> {
  const own = session.fromPartition("persist:server");
  await restrict(own, origins, onPanel);
  const window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 360, minHeight: 480, title: strings.app,
    webPreferences: {
      session: own, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true,
      webviewTag: false, plugins: false, devTools: false, disableDialogs: true, navigateOnDragDrop: false, enableWebSQL: false,
      // Elsewhere than on macOS the engine would fetch dictionaries from its maker.
      spellcheck: isMac,
    },
  });
  guard(window, origins);
  return window;
}

/** Shows the server's page. When it cannot be reached, the window asks what to do. */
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

function guard(window: BrowserWindow, origins: Origins): void {
  const contents = window.webContents;
  let isAsking = false, isFailed = false;
  /** One question at a time, so that a page cannot bury the person in them. */
  const ask = async (options: MessageBoxOptions): Promise<number | undefined> => {
    if (isAsking || window.isDestroyed()) return undefined;
    isAsking = true;
    try { return (await dialog.showMessageBox(window, { noLink: true, ...options })).response; } finally { isAsking = false; }
  };
  const offer = async (url: string): Promise<void> => {
    if (!isWebAddress(url) || url.length > longestAddress) return;
    const { href } = new URL(url);
    if (await ask({ type: "question", message: strings.outside, detail: href, buttons: [strings.open, strings.cancel], defaultId: 1, cancelId: 1 }) === 0) await shell.openExternal(href);
  };
  /** There is no page to go on with. */
  const askAgain = (words: { message: string; detail?: string }): void => {
    if (isFailed || window.isDestroyed()) return;
    isFailed = true;
    void dialog.showMessageBox(window, { type: "warning", noLink: true, ...words, buttons: [strings.again, strings.quit], defaultId: 0, cancelId: 1 }).then(({ response }) => {
      isFailed = false;
      if (response === 0) void openPage(window, origins.server); else app.quit();
    });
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
    if (!isServer(origins, contents.getURL())) askAgain({ message: strings.sentAway(new URL(origins.server).host) });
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
    if (isMainFrame && code !== -3) askAgain({ message: strings.away(new URL(origins.server).host), detail: [...(isMac ? [strings.awayMac] : []), description].join("\n\n") });
  });
}
