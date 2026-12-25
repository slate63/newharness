import { app, dialog, Menu } from "electron";
import { makePageWindow, openPage } from "./page-window.ts";
import { type Origins, readAddress, resolverRules } from "./session-rules.ts";
import { AppStorage } from "./storage.ts";
import { strings } from "./strings/en.ts";

/** The desktop app: one window with the page of the one server it knows. */
function begin(): void {
  const storage = new AppStorage(app.getPath("userData"));
  const given = app.commandLine.getSwitchValue("server");
  const address = readAddress(given);
  if (address !== undefined && address !== storage.server()?.server) storage.saveServer({ server: address, panel: address });
  const origins = given && address === undefined ? undefined : storage.server();

  // These count for the whole program and must stand before the engine starts.
  app.enableSandbox();
  app.commandLine.appendSwitch("host-resolver-rules", resolverRules(origins));
  // Otherwise a page that uses WebRTC makes the engine join a group on the local network, in order to give out names in place of addresses.
  // The window lets WebRTC find no address at all, so there is nothing to hide.
  app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => start(storage, origins, given));
}

async function start(storage: AppStorage, origins: Origins | undefined, given: string): Promise<void> {
  // Names are asked of the person's own network, never of a public service.
  app.configureHostResolver({ secureDnsMode: "off" });
  // The menu that Electron makes by itself has links to its maker and the developer tools.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: process.platform === "darwin" ? "appMenu" : "fileMenu" }, { role: "editMenu" },
    { label: strings.view, submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
  ]));
  if (!origins) {
    await dialog.showMessageBox({ type: "info", message: given ? strings.badServer(given) : strings.noServer, detail: strings.noServerHelp });
    app.quit();
    return;
  }

  /** The page only says where the side panel is. Whoever alters the page could name any address, so the person decides, and is asked once in each start. */
  let isAsked = false;
  const offerPanel = async (panel: string): Promise<void> => {
    if (isAsked) return;
    isAsked = true;
    const { response } = await dialog.showMessageBox(window, { type: "question", noLink: true, message: strings.panel, detail: strings.panelHelp(panel), buttons: [strings.allow, strings.refuse], defaultId: 1, cancelId: 1 });
    if (response !== 0) return;
    storage.saveServer({ server: origins.server, panel });
    app.relaunch();
    app.quit();
  };
  const window = await makePageWindow(origins, (panel) => void offerPanel(panel));
  app.on("second-instance", () => {
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  await openPage(window, origins.server);
}

if (app.requestSingleInstanceLock()) begin();
else app.quit();
