import { join, resolve } from "node:path";
import { app, type BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";
import { computer } from "./computer.ts";
import { dailyItems, KeepAwake } from "./daily.ts";
import { Inbox, readGiven, readWords } from "./inbox.ts";
import { openBridge } from "./page-bridge.ts";
import { bringForward, makePageWindow, openPage, prepareSession } from "./page-window.ts";
import { addQuickWindow } from "./quick-window.ts";
import { type Origins, resolverRules } from "./session-rules.ts";
import { AppStorage } from "./storage.ts";
import { strings } from "./strings/en.ts";
import { askAddress, askQuestion, nameWindows, prepareWindows } from "./windows/open.ts";

/** The desktop app: a window with the page of the one server it knows, and a small one that a key opens from every program. */
function begin(inbox: Inbox): void {
  const storage = new AppStorage(app.getPath("userData"));
  const origins = storage.server();

  // These count for the whole program and must stand before the engine starts.
  app.enableSandbox();
  nameWindows();
  app.commandLine.appendSwitch("host-resolver-rules", resolverRules(origins));
  // Otherwise a page that uses WebRTC makes the engine join a group on the local network, in order to give out names in place of addresses.
  // The window lets WebRTC find no address at all, so there is nothing to hide.
  app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
  // Whoever looks for Bluetooth devices or serial ports makes the engine wait for the system's Bluetooth, and on a Mac the whole app can stand still over it,
  // before it is asked anything. No page here uses a device, so the ways to them are not there. What stands at this switch already stays.
  const without = app.commandLine.getSwitchValue("disable-blink-features");
  app.commandLine.appendSwitch("disable-blink-features", [...(without ? [without] : []), "WebBluetooth", "Serial", "WebHID", "WebUSB"].join(","));
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(() => start(storage, origins, inbox));
}

async function start(storage: AppStorage, origins: Origins | undefined, inbox: Inbox): Promise<void> {
  // Names are asked of the person's own network, never of a public service.
  app.configureHostResolver({ secureDnsMode: "off" });
  await prepareWindows(join(app.getAppPath(), "dist"));
  /** The rules for names are fixed when the engine starts, so another address needs another start. */
  const startAgain = (next: Origins): void => {
    storage.saveServer(next);
    // What this start was given must not come a second time once the page has it, and never goes to another server than the one it came for.
    const isGone = origins !== undefined && (next.server !== origins.server || !inbox.isWaiting());
    app.relaunch(isGone ? { args: process.argv.slice(1).filter((each, index) => index + 1 < firstWord || each.startsWith("-")) } : undefined);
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
  const own = await prepareSession(origins, (panel) => void offerPanel(panel));
  const window = makePageWindow(own, origins, { path: "/", holdsWork: true, onLost: (problem) => askServer(window, problem) }, { width: 1280, height: 860, minWidth: 360, minHeight: 480 });
  const bridge = openBridge(window, origins, computer, inbox);
  const awake = new KeepAwake(storage.keepsAwake());
  computer.onChange(() => { bridge.stateChanged(); awake.work(computer.isWorking()); });
  const chooseKey = addQuickWindow({ own, origins, main: window, bridge }, storage);
  makeMenu(() => void askServer(window), [{ label: strings.chooseKey, click: chooseKey }, ...dailyItems(storage, awake)]);
  inbox.open({ tell: () => { bridge.tell("compose", {}); }, show: () => bringForward(window), connect: bridge.connectByLink });
  // The page came after all, for example because the person loaded it again from the menu.
  window.webContents.on("did-navigate", () => { lost = ""; });
  await openPage(window, origins.server);
}

/** The menu that Electron makes by itself has links to its maker and the developer tools. */
function makeMenu(changeServer?: () => void, daily: MenuItemConstructorOptions[] = []): void {
  const server: MenuItemConstructorOptions[] = changeServer ? [{ label: strings.changeServer, click: changeServer }, ...daily, { type: "separator" }] : [];
  const first: MenuItemConstructorOptions = process.platform === "darwin"
    ? { label: strings.app, submenu: [{ role: "about" }, { type: "separator" }, ...server, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }
    : { label: strings.file, submenu: [...server, { role: "quit" }] };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    first, { role: "editMenu" },
    { label: strings.view, submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
  ]));
}

/** Where the words begin that the app was given. An app that is not packed has its own folder before them. */
const firstWord = process.defaultApp ? process.argv.findIndex((each, index) => index > 0 && resolve(each) === app.getAppPath()) + 1 || process.argv.length : 1;
const given = readWords(process.argv.slice(firstWord));
// The start that runs already gets only what was read here, so no switch goes over with it.
if (given && app.requestSingleInstanceLock(given)) {
  const inbox = new Inbox();
  // On macOS both can come before the engine is ready.
  app.on("open-url", (event, link) => { event.preventDefault(); inbox.add({ link }); });
  app.on("open-file", (event, path) => { event.preventDefault(); inbox.add({ files: [path] }); });
  // Its own list of words is not looked at: the engine adds to it. The other start has read them already.
  app.on("second-instance", (_event, _words, _folder, data) => {
    const more = readGiven(data);
    if (more && ("link" in more || more.files.length)) inbox.add(more); else inbox.show();
  });
  inbox.add(given);
  begin(inbox);
} else app.quit();
