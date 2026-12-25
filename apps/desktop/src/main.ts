import { join } from "node:path";
import { app, type BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";
import { computer } from "./computer.ts";
import { openBridge } from "./page-bridge.ts";
import { makePageWindow, openPage } from "./page-window.ts";
import { type Origins, resolverRules } from "./session-rules.ts";
import { AppStorage } from "./storage.ts";
import { strings } from "./strings/en.ts";
import { askAddress, askQuestion, nameWindows, prepareWindows } from "./windows/open.ts";

/** The desktop app: one window with the page of the one server it knows. */
function begin(): void {
  const storage = new AppStorage(app.getPath("userData"));
  const origins = storage.server();

  // These count for the whole program and must stand before the engine starts.
  app.enableSandbox();
  nameWindows();
  app.commandLine.appendSwitch("host-resolver-rules", resolverRules(origins));
  // Otherwise a page that uses WebRTC makes the engine join a group on the local network, in order to give out names in place of addresses.
  // The window lets WebRTC find no address at all, so there is nothing to hide.
  app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => start(storage, origins));
}

async function start(storage: AppStorage, origins: Origins | undefined): Promise<void> {
  // Names are asked of the person's own network, never of a public service.
  app.configureHostResolver({ secureDnsMode: "off" });
  await prepareWindows(join(app.getAppPath(), "dist"));
  /** The rules for names are fixed when the engine starts, so another address needs another start. */
  const startAgain = (next: Origins): void => {
    storage.saveServer(next);
    app.relaunch();
    app.quit();
  };

  if (!origins) {
    makeMenu();
    const address = await askAddress();
    if (address === undefined) app.quit(); else startAgain({ server: address, panel: address });
    return;
  }

  let isChanging = false, lost = "";
  /** `problem`: why there is no page now. Without one the person came from the menu, and the page goes on when nothing changes. */
  const askServer = async (window: BrowserWindow, problem = ""): Promise<void> => {
    lost = problem || lost;
    if (isChanging) return;
    isChanging = true;
    const address = await askAddress({ address: origins.server, problem }, window);
    isChanging = false;
    const isLost = lost !== "";
    lost = "";
    if (address !== undefined && address !== origins.server) startAgain({ server: address, panel: address });
    else if (isLost && address === undefined) app.quit();
    else if (isLost) void openPage(window, origins.server);
  };

  /** The page only says where the side panel is. Whoever alters the page could name any address, so the person decides, and is asked once in each start. */
  let isAsked = false;
  const offerPanel = async (panel: string): Promise<void> => {
    if (isAsked) return;
    isAsked = true;
    const { allow } = await askQuestion({ title: strings.panel, server: origins.server, note: strings.panelHelp, subject: panel, kind: "text" });
    if (allow) startAgain({ server: origins.server, panel });
  };
  const window = await makePageWindow(origins, (panel) => void offerPanel(panel), (problem) => askServer(window, problem));
  openBridge(window, origins, computer);
  makeMenu(() => void askServer(window));
  // The page came after all, for example because the person loaded it again from the menu.
  window.webContents.on("did-navigate", () => { lost = ""; });
  app.on("second-instance", () => {
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  await openPage(window, origins.server);
}

/** The menu that Electron makes by itself has links to its maker and the developer tools. */
function makeMenu(changeServer?: () => void): void {
  const server: MenuItemConstructorOptions[] = changeServer ? [{ label: strings.changeServer, click: changeServer }, { type: "separator" }] : [];
  const first: MenuItemConstructorOptions = process.platform === "darwin"
    ? { label: strings.app, submenu: [{ role: "about" }, { type: "separator" }, ...server, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }
    : { label: strings.file, submenu: [...server, { role: "quit" }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    first, { role: "editMenu" },
    { label: strings.view, submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
  ]));
}

if (app.requestSingleInstanceLock()) begin();
else app.quit();
