import { contextBridge, ipcRenderer } from "electron";
import { type Answer, callNames, eventNames, longestText, mostWaiting, offers } from "./bridge-shapes.ts";

/**
 * Gives the server's page the few things it can ask the app for. Nothing is decided here: the app checks who asks and for what at every call. This side
 * only keeps back what is far too large or too much, so that a page cannot make the app's own program carry it.
 */
const handlers = new Map<unknown, Set<(value: unknown) => void>>(eventNames.map((name) => [name, new Set()]));
ipcRenderer.on("bridge-event", (_event, name: unknown, value: unknown) => {
  for (const handler of handlers.get(name) ?? []) {
    // One that fails must not keep the others from hearing it.
    try { handler(value); } catch { /* The page's own mistake. */ }
  }
});

const isShort = (value: unknown): boolean => value === undefined || (typeof value === "string" && value.length <= longestText);
/** Nothing, one short text, or a few of them by name. */
function isSmall(args: unknown): boolean {
  if (typeof args !== "object" || args === null) return isShort(args);
  if (Object.getPrototypeOf(args) !== Object.prototype) return false;
  const values = Object.values(args);
  return values.length <= 4 && values.every(isShort);
}

let waiting = 0;
contextBridge.exposeInMainWorld("newharnessDesktop", {
  version: 1, platform: process.platform, has: [...offers],
  call: async (name: unknown, args: unknown): Promise<unknown> => {
    if (!callNames.some((each) => each === name) || !isSmall(args)) throw new Error("refused");
    if (waiting >= mostWaiting) throw new Error("too-often");
    waiting++;
    try {
      const answer = (await ipcRenderer.invoke("bridge", name, args)) as Answer;
      if ("problem" in answer) throw new Error(answer.problem);
      return answer.value;
    } finally { waiting--; }
  },
  on: (name: unknown, handler: unknown): (() => void) => {
    const those = handlers.get(name);
    if (!those || typeof handler !== "function") throw new Error("refused");
    // Its own, so that the same handler can be given twice and each taken away by itself.
    const each = (value: unknown): void => { (handler as (value: unknown) => void)(value); };
    those.add(each);
    return () => { those.delete(each); };
  },
});
