// TEMPORARY: the app's own windows with made-up data, beside a page of a server.
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import * as open from "../../../apps/desktop/src/windows/open.ts";

app.enableSandbox();
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", ({ message }) => console.error("NOTE console", contents.id, message));
  contents.on("preload-error", (_e, path, error) => console.error("NOTE preload", path, error));
  contents.on("did-fail-load", (_e, code, text, url) => console.error("NOTE failed", contents.id, code, text, url));
  contents.on("render-process-gone", (_e, details) => console.error("NOTE gone", contents.id, JSON.stringify(details)));
});
open.nameWindows();
app.on("window-all-closed", () => undefined);
void app.whenReady().then(async () => {
  await open.prepareWindows(join(app.getAppPath(), "../../../apps/desktop/dist"));
  const other = new BrowserWindow({ width: 900, height: 640 });
  await other.loadURL("data:text/html,<title>other</title><input autofocus id=x style='width:90%25'>");
  Object.assign(globalThis, { open, given: [] as unknown[] });
});
