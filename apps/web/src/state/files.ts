import type { MadeFile } from "@newharness/protocol";
import { saveTicket } from "../host.ts";
import { smallerCopy } from "../pictures/smaller.ts";
import { getPicture, uploadFileView } from "../protocol-client.ts";
import { attempt, call, explain } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { showPanel } from "./view.ts";

/** The files that steps of the open conversation made or tools handed over, newest first. `shown` is the one that is open in the panel. */
export type FilesState = { conversationId: string | null; list: MadeFile[] | null; bytes: number; /** There are older ones that are not listed. */ more: boolean; problem: string | null; shown: string | null };
const empty: FilesState = { conversationId: null, list: null, bytes: 0, more: false, problem: null, shown: null };
export const files = createStore<FilesState>(empty);

/** One step can tell of its files more than once, a moment apart. */
const pause = 150;
let timer: ReturnType<typeof setTimeout> | undefined;
let loading: Promise<void> | null = null;
let again = false;
onLeft(() => {
  clearTimeout(timer);
  timer = undefined;
  files.set(empty);
});

/** One request at a time: whoever asks meanwhile gets one more after it. */
export function loadFiles(conversationId: string): Promise<void> {
  if (files.get().conversationId !== conversationId) files.set({ ...empty, conversationId });
  again = true;
  loading ??= load();
  return loading;
}
async function load(): Promise<void> {
  while (again) {
    again = false;
    const { conversationId } = files.get();
    if (conversationId === null) break;
    const put = (next: Partial<FilesState>): void => files.set((state) => (state.conversationId === conversationId ? { ...state, ...next } : state));
    try {
      const { files: list, bytes, more } = await call("files.list", { conversationId });
      put({ list, bytes, more, problem: null });
    } catch (error) {
      put({ problem: explain(error) });
    }
  }
  // In the same step as the last look at `again`, so that nobody who asks is forgotten.
  loading = null;
}

export function filesChanged(conversationId: string): void {
  if (conversationId !== files.get().conversationId) return;
  timer ??= setTimeout(() => {
    timer = undefined;
    const open = files.get().conversationId;
    if (open !== null) void loadFiles(open);
  }, pause);
}
/** The model is to look at a picture that is too large for it or of a kind it may not take. The server draws none, so it asks here. */
async function giveSmallerCopy(conversationId: string, fileId: string, side: number): Promise<void> {
  try {
    const copy = await smallerCopy(await getPicture({ conversationId, fileId }), side);
    if (copy) await uploadFileView(conversationId, fileId, copy);
  } catch { /* another page was first, or the model goes on without it and is told why */ }
}
onPushed((event) => {
  if (event.type === "files.changed") filesChanged(event.conversationId);
  else if (event.type === "picture.wanted") void giveSmallerCopy(event.conversationId, event.fileId, event.side);
  // A command that only takes files away names none, and the server tells nobody.
  else if (event.type === "conversation.event" && event.event.kind === "tool" && event.event.body.name === "run" && files.get().list?.length) filesChanged(event.event.conversationId);
});

/** The listed file that a text names exactly: by its path, or by its name when only one has it. */
export function fileNamed(list: readonly MadeFile[], text: string): MadeFile | null {
  const byPath = list.find((file) => file.path === text);
  if (byPath) return byPath;
  const [only, second] = list.filter((file) => file.name === text);
  return only && !second ? only : null;
}

/** Opens one file in the panel, or with null the list. */
export function showFile(id: string | null): void {
  files.set((state) => ({ ...state, shown: id }));
  showPanel("files");
}

/** Without an id, all that are listed as one archive. */
export const downloadFile = (conversationId: string, id?: string): void => void attempt(async () => saveTicket((await call("files.download", { conversationId, ...(id !== undefined && { id }) })).ticket));
