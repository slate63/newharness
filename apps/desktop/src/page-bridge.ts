import { type BrowserWindow, shell, type WebContents, type WebFrameMain } from "electron";
import { type Answer, type CallName, type EventName, longestText, mainCalls, type Note, quickCalls } from "./bridge-shapes.ts";
import { type Computer, type ComputerState, Refusal } from "./computer.ts";
import type { Inbox } from "./inbox.ts";
import { Notices } from "./page-notices.ts";
import { bringForward } from "./page-window.ts";
import { isServer, type Origins } from "./session-rules.ts";

/**
 * What the server's page can ask the app for. The page may have been altered on its way, so nothing it says links a folder, allows or changes anything,
 * or connects the computer. It can only bring up a window of the app, in which the person decides.
 */

/** So many calls of a kind are carried out within a minute. What brings something to the front is rare, because a person is behind it. */
const mostInAMinute: Record<CallName, number> = { state: 60, chooseFolder: 5, openFolders: 5, connect: 5, notify: 10, reveal: 10, take: 120, openConversation: 10 };

const refuse = (): never => { throw new Refusal("refused"); };
const nothing = (args: unknown): void => { if (args !== undefined) refuse(); };
const text = (value: unknown, longest: number, form = /^/): string => (typeof value === "string" && value.length <= longest && form.test(value) ? value : refuse());
/** The fields of a call, and no others. */
function fields<Name extends string>(args: unknown, names: readonly Name[]): Partial<Record<Name, unknown>> {
  if (typeof args !== "object" || args === null || Array.isArray(args) || Object.keys(args).some((key) => !names.some((name) => name === key))) return refuse();
  return args as Partial<Record<Name, unknown>>;
}
const id = /^[\w-]{1,64}$/;
const seen = /^[^\p{Cc}]+$/u;
const between = process.platform === "win32" ? /[\\/]/ : "/";
/** Steps from the top of the folder, none of which leads up or is empty. The computer's own rules judge it again. */
function inside(value: unknown): string {
  const path = text(value, 1000, seen);
  return path.split(between).some((step) => step === "" || step === "." || step === "..") ? refuse() : path;
}
const joinText = /^nhj1\.[\w-]+$/;

/** Only what the page may know: never where a folder is. */
const shown = ({ connected, folders }: ComputerState): ComputerState => ({ connected, folders: folders.map(({ id: workspace, name }) => ({ id: workspace, name })) });

export type PageBridge = {
  /** Tells the page something by itself. A page that is not the server's hears nothing. */
  tell(name: Exclude<EventName, "state">, value: Record<string, string>): void;
  /** Says anew which folders are linked. */
  stateChanged(): void;
  /**
   * Answers the page of the small window too, which gets two of the calls. The limits, the one window that asks and the notifications are the same ones,
   * so a page gains nothing by being shown twice.
   */
  serveQuick(window: BrowserWindow): void;
  /** Asks the person whether to connect this computer, because a link wants it. Gives why nobody was asked. */
  connectByLink(join: string): Promise<Note | undefined>;
};

/** `inbox` holds what was opened with the app. */
export function openBridge(window: BrowserWindow, origins: Origins, computer: Computer, inbox: Inbox): PageBridge {
  /** Asked at every call, because the frame can hold another page by now. What a page of the server shows without its rights has the origin `null`. */
  const isServersPage = ({ mainFrame }: WebContents, frame: WebFrameMain | null): frame is WebFrameMain =>
    frame !== null && !frame.detached && frame.frameTreeNodeId === mainFrame.frameTreeNodeId && frame.origin === origins.server && isServer(origins, frame.url);
  /** Whether there was a page to hear it. */
  const send = (name: EventName, value: unknown): boolean => {
    if (window.isDestroyed() || !isServersPage(window.webContents, window.webContents.mainFrame)) return false;
    window.webContents.mainFrame.send("bridge-event", name, value);
    return true;
  };

  const times = new Map<CallName, number[]>();
  const count = (name: CallName): void => {
    const now = performance.now(), recent = (times.get(name) ?? []).filter((time) => now - time < 60_000);
    if (recent.length >= mostInAMinute[name]) throw new Refusal("too-often");
    times.set(name, [...recent, now]);
  };
  let isAsking = false;
  /** One window at a time, whichever call it is for. */
  const once = async <T>(ask: () => Promise<T>): Promise<T> => {
    if (isAsking) throw new Refusal("already-open");
    isAsking = true;
    try { return await ask(); } finally { isAsking = false; }
  };
  const notices = new Notices(window, (conversationId) => send("open", { conversationId }));

  const calls: Record<CallName, (args: unknown, from: BrowserWindow) => unknown> = {
    state: (args) => {
      nothing(args);
      // The page listens from now on, and may have missed that something waits.
      if (inbox.isWaiting()) setImmediate(() => send("compose", {}));
      return shown(computer.state());
    },
    openFolders: (args) => { nothing(args); computer.openFolders(); return true; },
    chooseFolder: async (args) => {
      nothing(args);
      const chosen = await once(() => computer.chooseFolder());
      return chosen ? { workspaceId: chosen.workspaceId } : null;
    },
    connect: (args) => { const join = text(args, longestText, joinText); return once(() => computer.connect(join)); },
    notify: (args) => {
      const { title, body, conversationId } = fields(args, ["title", "body", "conversationId"]);
      return notices.show({ title: text(title, 200, /\S/), body: text(body, 300), conversationId: conversationId === undefined ? undefined : text(conversationId, 64, id) });
    },
    reveal: async (args) => {
      const { workspaceId, path } = fields(args, ["workspaceId", "path"]);
      const file = await computer.fileInLinkedFolder(text(workspaceId, 64, id), inside(path));
      if (file === undefined) return false;
      // Only shows where it lies. Opening it could run it.
      shell.showItemInFolder(file);
      return true;
    },
    openConversation: (args, from) => {
      const conversationId = text(args, 64, id);
      // A person pressed a button there. A page that is hidden must not bring anything to the front.
      if (!from.isVisible() || !from.isFocused()) return refuse();
      const isHeard = send("open", { conversationId });
      if (isHeard) from.hide();
      bringForward(window);
      return isHeard;
    },
    // With "nothing" the page says that nobody is there any more to take it.
    take: (args) => {
      if (args !== "nothing") { nothing(args); return inbox.take(); }
      inbox.empty();
      return null;
    },
  };

  const serve = (from: BrowserWindow, allowed: readonly CallName[]): void => from.webContents.ipc.handle("bridge", async ({ senderFrame }, name: unknown, args: unknown): Promise<Answer> => {
    try {
      const asked = allowed.find((each) => each === name);
      if (!isServersPage(from.webContents, senderFrame) || asked === undefined) return { problem: "refused" };
      count(asked);
      const value = await calls[asked](args, from);
      // It may have taken a while, and what was opened with the app is for this page alone.
      return isServersPage(from.webContents, senderFrame) ? { value } : { problem: "refused" };
    } catch (error) {
      if (error instanceof Refusal) return { problem: error.problem };
      console.error("A call of the page failed:", error);
      return { problem: "failed" };
    }
  });
  serve(window, mainCalls);
  return {
    tell: send, stateChanged: () => { send("state", shown(computer.state())); }, serveQuick: (quick) => serve(quick, quickCalls),
    connectByLink: async (join) => {
      if (computer.state().connected) return "connected";
      try { await once(() => computer.connect(join)); } catch (error) {
        if (!(error instanceof Refusal)) console.error("Connecting by a link failed:", error);
        // When another window asks already, the person sees that one.
        else if (error.problem === "already-open") return undefined;
        return "not-available";
      }
      return undefined;
    },
  };
}
