// Loaded before the app: notes what it wanted of the computer.
const { app, dialog, shell } = require("electron");
const seen = (globalThis.seen = { questions: [], opened: [], relaunched: 0 });
dialog.showMessageBoxSync = (...all) => { const { message, detail } = all.at(-1); seen.questions.push({ message, detail }); return 1; };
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
