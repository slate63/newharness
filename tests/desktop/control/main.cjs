// Electron without any of the app's rules, to show what gets out without them.
const { app, BrowserWindow } = require("electron");
app.on("window-all-closed", () => app.quit());
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1200, height: 800 });
  // What the app always sets. Without it Electron ends any frame of its own origin that uses WebRTC.
  if (process.env.NH_WEBRTC) window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  window.loadURL(app.commandLine.getSwitchValue("server"));
});
