import { type HostFunction, HostFunctionName } from "@newharness/protocol";
import { RequestError } from "./protocol-client.ts";
import { strings } from "./strings.ts";

/**
 * The desktop app, when this page is shown in it. The page asks and the app decides, in windows of its own: linking a folder, connecting the computer and
 * everything that changes a file. What comes from the app is checked here too, because it can be another version than this page expects.
 */
export type DesktopBridge = {
  platform: "darwin" | "win32" | "linux";
  /** What the app does in the browser's place. */
  has: ReadonlySet<HostFunction["name"]>;
  state(): Promise<ComputerState>;
  /** The workspace that stands for the folder, or null when the person chose none. */
  chooseFolder(): Promise<{ workspaceId: string } | null>;
  openFolders(): Promise<void>;
  /** Takes the text that the server makes for a computer. Whether the person agreed. */
  connect(text: string): Promise<boolean>;
  /** Whether it was shown. */
  notify(notice: { title: string; body: string; conversationId?: string }): Promise<boolean>;
  /** Shows a file of a linked folder in the computer's file manager, and opens it with nothing. */
  reveal(workspaceId: string, path: string): Promise<boolean>;
  /** Shows a conversation in the main window. Only the small window can ask for this. Whether the main window had a page to show it. */
  openConversation(conversationId: string): Promise<boolean>;
  /** The next thing that was opened with the app: a file from the person, or what a link named. Null when there is nothing more. Each comes once. */
  take(): Promise<Opened | null>;
  /** Lets the app forget whatever still waits. */
  dropOpened(): Promise<void>;
  /** Hears that something waits to be taken. */
  onOpened(listener: () => void): () => void;
  onOpen(listener: (conversationId: string) => void): () => void;
  onState(listener: (state: ComputerState) => void): () => void;
};
/** The folders of this computer, by the ids of their workspaces. */
export type ComputerState = { connected: boolean; folders: { id: string; name: string }[] };

const notes = strings.desktop.opened.notes;
export type OpenedNote = keyof typeof notes;
export type Opened = { kind: "file"; file: File } | { kind: "text"; text: string } | { kind: "conversation"; id: string } | { kind: "note"; note: OpenedNote; name: string };
/** The app gives no longer text of a link. */
const longestText = 4000;

const words = strings.desktop.problems;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,64}$/.test(value);
const isProblem = (value: string): value is keyof typeof words => Object.hasOwn(words, value);
const wrong = (): never => { throw new RequestError("refused", words.failed); };

function readState(value: unknown): ComputerState {
  if (!isRecord(value) || typeof value.connected !== "boolean" || !Array.isArray(value.folders)) return wrong();
  const folders = (value.folders as unknown[]).slice(0, 100).flatMap((each) => (isRecord(each) && isId(each.id) && typeof each.name === "string" ? [{ id: each.id, name: each.name.slice(0, 60) }] : []));
  return { connected: value.connected, folders };
}
/** By the end of the name, as a browser does it for a file that is dropped on the page. Only pictures are drawn before they are sent. */
const pictureTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
function readOpened(value: unknown): Opened {
  if (!isRecord(value)) return wrong();
  const { kind, name, bytes, text, id, note } = value;
  if (kind === "file" && typeof name === "string" && /^[^/\\]{1,255}$/.test(name) && ArrayBuffer.isView(bytes)) {
    return { kind, file: new File([bytes as Uint8Array<ArrayBuffer>], name, { type: pictureTypes[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "" }) };
  }
  if (kind === "text" && typeof text === "string" && text !== "" && text.length <= longestText) return { kind, text };
  if (kind === "conversation" && isId(id)) return { kind, id };
  if (kind === "note" && typeof note === "string" && Object.hasOwn(notes, note)) return { kind, note: note as OpenedNote, name: typeof name === "string" ? name.slice(0, 255) : "" };
  return wrong();
}
const readBoolean = (value: unknown): boolean => (typeof value === "boolean" ? value : wrong());

/** Null for whatever is not the bridge that this page knows. */
function read(given: unknown): DesktopBridge | null {
  if (!isRecord(given)) return null;
  const { version, platform, has, call, on } = given;
  if (version !== 1 || (platform !== "darwin" && platform !== "win32" && platform !== "linux") || !Array.isArray(has) || typeof call !== "function" || typeof on !== "function") return null;
  const ask = async (name: string, args?: unknown): Promise<unknown> => {
    try {
      return await (call as (name: string, args: unknown) => Promise<unknown>)(name, args);
    } catch (error) {
      const said = error instanceof Error ? error.message : "";
      throw new RequestError("refused", words[isProblem(said) ? said : "failed"]);
    }
  };
  const listen = (name: string, handler: (value: unknown) => void): (() => void) => {
    const stop = (on as (name: string, handler: (value: unknown) => void) => unknown)(name, handler);
    return () => { if (typeof stop === "function") stop(); };
  };
  return {
    platform, has: new Set(HostFunctionName.options.filter((name) => has.includes(name))),
    state: async () => readState(await ask("state")),
    chooseFolder: async () => {
      const chosen = await ask("chooseFolder");
      if (chosen === null) return null;
      return isRecord(chosen) && isId(chosen.workspaceId) ? { workspaceId: chosen.workspaceId } : wrong();
    },
    openFolders: async () => { await ask("openFolders"); },
    connect: async (text) => readBoolean(await ask("connect", text)),
    notify: async ({ title, body, conversationId }) => readBoolean(await ask("notify", { title: title.slice(0, 200), body: body.slice(0, 300), ...(conversationId !== undefined && { conversationId }) })),
    reveal: async (workspaceId, path) => readBoolean(await ask("reveal", { workspaceId, path })),
    openConversation: async (conversationId) => readBoolean(await ask("openConversation", conversationId)),
    take: async () => { const opened = await ask("take"); return opened === null ? null : readOpened(opened); },
    dropOpened: async () => { await ask("take", "nothing"); },
    onOpened: (listener) => listen("compose", listener),
    onOpen: (listener) => listen("open", (value) => { if (isRecord(value) && isId(value.conversationId)) listener(value.conversationId); }),
    onState: (listener) => listen("state", (value) => listener(readState(value))),
  };
}

let known: DesktopBridge | null | undefined;
/** The app around this page, or null in a browser. */
export const desktop = (): DesktopBridge | null => (known === undefined ? (known = read((globalThis as { newharnessDesktop?: unknown }).newharnessDesktop)) : known);
