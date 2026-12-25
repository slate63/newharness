// TEMPORARY: the app's own windows with made-up data, beside a page of a server.
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import * as open from "../../../apps/desktop/src/windows/open.ts";

app.enableSandbox();
open.nameWindows();
app.on("window-all-closed", () => undefined);
void app.whenReady().then(async () => {
  await open.prepareWindows(join(app.getAppPath(), "../../../apps/desktop/dist"));
  const other = new BrowserWindow({ width: 900, height: 640 });
  await other.loadURL("data:text/html,<title>other</title><input autofocus id=x style='width:90%25'>");
  Object.assign(globalThis, { open, given: [] as unknown[] });
});
