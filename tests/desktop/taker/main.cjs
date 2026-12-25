// TEMPORARY: another program that has a global key, and a window of its own to type in.
const { app, BrowserWindow, globalShortcut } = require("electron");
app.on("window-all-closed", () => undefined);
app.whenReady().then(() => { globalThis.window = new BrowserWindow({ width: 500, height: 300, x: 20, y: 20 }); globalThis.window.loadURL("data:text/html,<title>taker</title><input id=x autofocus>"); globalThis.fired = 0; globalThis.take = (name) => globalShortcut.register(name, () => { globalThis.fired++; }); });
