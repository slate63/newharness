import { contextBridge, ipcRenderer } from "electron";
import type { Calls } from "./shapes.ts";

/** Gives each of the app's own windows the few calls it needs. The app checks every one of them again. */
const calls: Calls = { read: () => ipcRenderer.invoke("read"), shown: () => ipcRenderer.invoke("shown") };
if (location.pathname === "/folders.html") {
  calls.act = (value) => ipcRenderer.invoke("act", value);
  calls.onChange = (listener) => { ipcRenderer.on("change", (_event, state: unknown) => listener(state)); };
} else calls.answer = (value) => ipcRenderer.invoke("answer", value);
contextBridge.exposeInMainWorld("own", calls);
