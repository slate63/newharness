import type { Attachment, Conversation, Params, QueuedMessage } from "@newharness/protocol";
import { RequestError, uploadFile } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { attempt, call, explain } from "./calls.ts";
import { putConversation } from "./conversations.ts";
import { go } from "./route.ts";
import { link, onLeft, session } from "./session.ts";
import { createStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/** What is being written, per conversation, so switching away loses nothing. A new chat keeps its files here until it exists. */
/** `source` is a file from this device, or something a connector offers, which the server fetches itself. */
export type DraftSource = { type: "file"; file: File } | { type: "resource"; connectorId: string; uri: string };
export type DraftFile = { key: number; name: string; source: DraftSource; uploaded: Attachment | null; private: boolean; /** Share of the upload that is done, from 0 to 1. */ progress: number };
export type Draft = { text: string; files: DraftFile[] };
export const newChat = "new";
export const newAgent = "new-agent";
/** Drafts whose conversation does not exist yet. */
export const isUnsent = (id: string): boolean => id === newChat || id === newAgent;
const emptyDraft: Draft = { text: "", files: [] };
const maxFiles = 20;

export const drafts = createStore<Record<string, Draft>>({});
onLeft(() => drafts.set({}));
let nextKey = 1;

export const draftOf = (all: Record<string, Draft>, id: string): Draft => all[id] ?? emptyDraft;
export const changeDraft = (id: string, change: (draft: Draft) => Draft): void => drafts.set((all) => ({ ...all, [id]: change(draftOf(all, id)) }));
const fileIn = (id: string, key: number): DraftFile | undefined => draftOf(drafts.get(), id).files.find((each) => each.key === key);
/** The server drops the copy; the page no longer needs it either way, so a failure is not worth a message. */
const forget = (conversationId: string, uploaded: Attachment | null | undefined): void => void (uploaded && call("attachments.remove", { conversationId, id: uploaded.id }).catch(() => undefined));

export function removeFile(id: string, key: number): void {
  forget(id, fileIn(id, key)?.uploaded);
  changeDraft(id, (draft) => ({ ...draft, files: draft.files.filter((each) => each.key !== key) }));
}

export const addFiles = (id: string, files: File[]): void => addSources(id, files.map((file) => ({ name: file.name, source: { type: "file", file } })));

export function addSources(id: string, sources: Pick<DraftFile, "name" | "source">[]): void {
  if (sources.length + draftOf(drafts.get(), id).files.length > maxFiles) return showToast("error", strings.attachments.tooMany);
  const added = sources.map((each): DraftFile => ({ ...each, key: nextKey++, uploaded: null, private: false, progress: 0 }));
  changeDraft(id, (draft) => ({ ...draft, files: [...draft.files, ...added] }));
  if (!isUnsent(id)) for (const entry of added) void upload(id, entry);
}

const changeFile = (id: string, key: number, change: Partial<DraftFile>): void => changeDraft(id, (draft) => ({ ...draft, files: draft.files.map((each) => (each.key === key ? { ...each, ...change } : each)) }));

/** The server learns about privacy when a file arrives, so a file that is already there is replaced. */
export function setPrivate(id: string, entry: DraftFile, isPrivate: boolean): void {
  forget(id, entry.uploaded);
  const next = { ...entry, private: isPrivate, uploaded: null, progress: 0 };
  changeFile(id, entry.key, next);
  if (!isUnsent(id)) void upload(id, next);
}

async function upload(id: string, entry: DraftFile): Promise<Attachment | null> {
  try {
    const { source } = entry;
    const uploaded = source.type === "file"
      ? await uploadFile(id, source.file, entry.private, (progress) => changeFile(id, entry.key, { progress }))
      : await call("connectors.attachResource", { id: source.connectorId, uri: source.uri, conversationId: id });
    // Meanwhile the file may have been removed, or be on its way again with another privacy.
    if (fileIn(id, entry.key)?.private === entry.private) changeFile(id, entry.key, { uploaded });
    else forget(id, uploaded);
    return uploaded;
  } catch (error) {
    if (fileIn(id, entry.key)?.private !== entry.private) return null;
    removeFile(id, entry.key);
    showToast("error", strings.attachments.failed(entry.name, explain(error)));
    return null;
  }
}

/** The last messages with files that were sent from this page, in case one is taken back while it waits. */
export const sentDrafts = createStore<Record<string, Draft>>({});
onLeft(() => sentDrafts.set({}));
/** A message with files can only be taken back where they were chosen. */
export const canTakeBack = ({ id, attachments }: QueuedMessage, own: Record<string, Draft>): boolean => attachments.length === 0 || own[id] !== undefined;
/** Takes back a message that the model has not read, and puts it in the message box. */
export const takeBack = (id: string, message: QueuedMessage): Promise<void | undefined> => attempt(async () => {
  const back = (): void => putBack(id, sentDrafts.get()[message.id] ?? { text: message.text, files: [] });
  try { await call("conversations.unsend", { id, eventId: message.id }); } catch (error) {
    if (!(error instanceof RequestError) || error.code !== "disconnected") throw error;
    // The answer was lost, and perhaps not the request. What the conversation holds now tells.
    await connected();
    const { queued, events } = await call("conversations.open", { id });
    if (events.some((event) => event.id === message.id)) return;
    if (queued?.some((each) => each.id === message.id)) await call("conversations.unsend", { id, eventId: message.id });
  }
  back();
});
const connected = (): Promise<void> => new Promise((resolve) => {
  const look = (): void => { if (link.get().status !== "open") return; stop(); resolve(); };
  const stop = link.subscribe(look);
  look();
});
/** Before what was written meanwhile. Not once the person has signed out: the next one at this page must not find it. */
const putBack = (id: string, draft: Draft): void => {
  if (session.get().phase === "signed-out") return;
  changeDraft(id, (current) => ({ text: current.text ? `${draft.text}\n${current.text}` : draft.text, files: [...draft.files, ...current.files] }));
};

/** Clears the draft at once and puts it back if the message could not be sent. */
export async function sendDraft(id: string): Promise<void> {
  const draft = draftOf(drafts.get(), id);
  changeDraft(id, () => emptyDraft);
  await sendNow(id, draft);
}
async function sendNow(id: string, draft: Draft): Promise<void> {
  try {
    const attachments = draft.files.flatMap(({ uploaded }) => (uploaded ? [uploaded.id] : []));
    const { eventId } = await call("conversations.send", { id, text: draft.text, ...(attachments.length > 0 && { attachments }) });
    if (draft.files.length) sentDrafts.set((all) => Object.fromEntries([...Object.entries(all), [eventId, draft]].slice(-maxFiles)));
  } catch (error) {
    putBack(id, draft);
    showToast("error", explain(error));
  }
}

export const startChat = (options: Params<"conversations.create">, from: string = newChat): Promise<void> => sendIn(from, () => call("conversations.create", options));
/** Sends the draft to a copy of the conversation and goes there. The original stays as it is, also when it is at work. */
export const sendToFork = (id: string): Promise<void> => sendIn(id, () => call("conversations.fork", { id }));

/** Sends a draft to a conversation that does not exist yet. It leaves its box at once, so it cannot be sent twice, and comes back if there will be none. */
async function sendIn(from: string, make: () => Promise<Conversation>): Promise<void> {
  const draft = draftOf(drafts.get(), from);
  changeDraft(from, () => emptyDraft);
  await attempt(async () => {
    const conversation = await make().catch((error: unknown) => { putBack(from, draft); throw error; });
    putConversation(conversation);
    const { id } = conversation;
    // They are uploaded once more, because a file belongs to one conversation.
    changeDraft(id, () => ({ text: "", files: draft.files.map((entry) => ({ ...entry, uploaded: null, progress: 0 })) }));
    for (const { uploaded } of draft.files) forget(from, uploaded);
    go({ screen: "conversation", id });
    const own = new Set(draft.files.map(({ key }) => key));
    const results = await Promise.all(draftOf(drafts.get(), id).files.map((entry) => upload(id, entry)));
    // The person may have gone on writing here meanwhile, and that stays in the box.
    const files = draftOf(drafts.get(), id).files.filter(({ key }) => own.has(key));
    // When a file was refused, the message waits in the composer so the user can decide what to do.
    if (results.includes(null) || files.some(({ uploaded }) => !uploaded)) return putBack(id, { text: draft.text, files: [] });
    changeDraft(id, (current) => ({ ...current, files: current.files.filter(({ key }) => !own.has(key)) }));
    await sendNow(id, { text: draft.text, files });
  });
}
