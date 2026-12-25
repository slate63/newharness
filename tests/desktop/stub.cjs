// Loaded before the app: notes what it wanted of the computer.
const { app, dialog, shell } = require("electron");
const seen = (globalThis.seen = { questions: [], opened: [], relaunched: 0 });
dialog.showMessageBoxSync = (...all) => { const { message, detail } = all.at(-1); seen.questions.push({ message, detail }); return 1; };
// What the page can ask the app for.
seen.shown = []; seen.openedPaths = []; seen.notices = []; seen.windows = []; seen.closedNotices = 0;
shell.showItemInFolder = (path) => { seen.shown.push(path); };
shell.openPath = async (path) => { seen.openedPaths.push(path); return ""; };
app.on("browser-window-created", (_event, window) => {
  const one = { name: "", at: Date.now(), closed: 0 };
  seen.windows.push(one);
  window.webContents.on("did-start-navigation", ({ url, isMainFrame }) => { if (isMainFrame && !one.name) one.name = url; });
  window.on("closed", () => { one.closed = Date.now(); });
});
if (process.env.NH_NOTICES) {
  const { Notification } = require("electron");
  Notification.isSupported = () => true;
  Notification.prototype.show = function () { seen.notices.push({ title: this.title, body: this.body }); (globalThis.notices ??= []).push(this); setImmediate(() => this.emit(process.env.NH_NOTICES === "failed" ? "failed" : "show", {})); };
  Notification.prototype.close = function () { seen.closedNotices++; this.emit("close", {}); };
}
shell.openExternal = async (url) => { seen.opened.push(url); };
app.relaunch = () => { seen.relaunched++; };
// Without a driver: tells what the address window says, and closes it.
if (process.env.NH_LED) {
  const { BrowserWindow } = require("electron");
  const timer = setInterval(async () => {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("/address.html") && each.isVisible());
    if (!window) return;
    clearInterval(timer);
    require("node:fs").writeFileSync(process.env.NH_LED, await window.webContents.executeJavaScript("document.body.innerText"));
    window.close();
  }, 200);
}
// Which keys the app took from the system. A test can press them itself, and can play another program that has them.
{
  const { globalShortcut } = require("electron");
  const keys = (globalThis.keys = { asked: [], held: {}, taken: (process.env.NH_TAKEN ?? "").split(",") });
  const register = globalShortcut.register.bind(globalShortcut), unregister = globalShortcut.unregister.bind(globalShortcut);
  globalShortcut.register = (name, press) => { keys.asked.push(name); const isHeld = !keys.taken.includes(name) && register(name, () => { keys.fired = (keys.fired ?? 0) + 1; press(); }); if (isHeld) keys.held[name] = press; return isHeld; };
  globalShortcut.unregister = (name) => { delete keys.held[name]; unregister(name); };
  seen.active = 0;
  app.on("did-become-active", () => { seen.active++; });
}
