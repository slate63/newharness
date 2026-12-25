// Electron without any of the app's rules, to show what gets out without them.
const { app, BrowserWindow } = require("electron");
app.on("window-all-closed", () => app.quit());
app.whenReady().then(() => new BrowserWindow({ width: 1200, height: 800 }).loadURL(app.commandLine.getSwitchValue("server")));
