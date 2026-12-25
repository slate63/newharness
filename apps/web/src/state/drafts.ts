import type { Attachment, Conversation, MadeFile, PanelItem, Params, QueuedMessage } from "@newharness/protocol";
import { smallerCopy } from "../pictures/smaller.ts";
import { RequestError, uploadFile, uploadPictureView } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { aboutAgain, aboutInFork, type DraftAbout } from "./about.ts";
import { attempt, call, explain } from "./calls.ts";
import { loadComments, takeComments } from "./comments.ts";
import { putConversation } from "./conversations.ts";
import { go } from "./route.ts";
import { onLeft, session } from "./session.ts";
import { createStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/** What is being written, per conversation, so switching away loses nothing. A new chat keeps its files here until it exists. */
/** `source` is a file from this device, something a connector offers, which the server fetches itself, or a file that a conversation made. */
export type DraftSource = { type: "file"; file: File } | { type: "resource"; connectorId: string; uri: string } | { type: "made"; file: Made };
/** A resource can have several parts. They come, are sent and go together. */
type Uploaded = Attachment & { others?: Attachment[] | undefined };
const partsOf = (uploaded: Uploaded | null | undefined): string[] => (uploaded ? [uploaded, ...(uploaded.others ?? [])].map(({ id }) => id) : []);
type Made = Pick<MadeFile, "id" | "conversationId" | "path">;
export type DraftFile = { key: number; name: string; source: DraftSource; uploaded: Uploaded | null; private: boolean; /** Share of the upload that is done, from 0 to 1. */ progress: number; /** A photo that could not be drawn again, so what the camera noted is still in it. */ keepsPlace?: boolean };
export type Draft = { text: string; files: DraftFile[]; /** The passage of an item that the message is about. */ about?: DraftAbout | undefined; /** Some of the text came from a link, so no key alone sends it. */ fromLink?: boolean | undefined };
export const newChat = "new";
export const newAgent = "new-agent";
/** Drafts whose conversation does not exist yet. */
export const isUnsent = (id: string): boolean => id === newChat || id === newAgent;
/** What the files take of a message's room. One that is still on its way counts as one. */
const partsIn = ({ files }: Draft): number => files.reduce((sum, { uploaded }) => sum + (partsOf(uploaded).length || 1), 0);
const emptyDraft: Draft = { text: "", files: [] };
const maxFiles = 20;
const retryAfter = 500;

export const drafts = createStore<Record<string, Draft>>({});
onLeft(() => drafts.set({}));
let nextKey = 1;

export const draftOf = (all: Record<string, Draft>, id: string): Draft => all[id] ?? emptyDraft;
export const changeDraft = (id: string, change: (draft: Draft) => Draft): void => drafts.set((all) => ({ ...all, [id]: change(draftOf(all, id)) }));
const fileIn = (id: string, key: number): DraftFile | undefined => draftOf(drafts.get(), id).files.find((each) => each.key === key);
/** The server drops the copy; the page no longer needs it either way, so a failure is not worth a message. */
const forget = (conversationId: string, uploaded: Uploaded | null | undefined): void => { for (const id of partsOf(uploaded)) call("attachments.remove", { conversationId, id }).catch(() => undefined); };

export function removeFile(id: string, key: number): void {
  forget(id, fileIn(id, key)?.uploaded);
  changeDraft(id, (draft) => ({ ...draft, files: draft.files.filter((each) => each.key !== key) }));
}

export const addFiles = (id: string, files: File[]): void => addSources(id, files.map((file) => ({ name: file.name, source: { type: "file", file } })));

export function addSources(id: string, sources: Pick<DraftFile, "name" | "source" | "keepsPlace">[]): void {
  if (sources.length + partsIn(draftOf(drafts.get(), id)) > maxFiles) return showToast("error", strings.attachments.tooMany);
  const added = sources.map((each): DraftFile => ({ ...each, key: nextKey++, uploaded: null, private: false, progress: 0 }));
  changeDraft(id, (draft) => ({ ...draft, files: [...draft.files, ...added] }));
  if (!isUnsent(id)) for (const entry of added) void upload(id, entry);
}

/** Copies a file that the conversation made into the message being written. */
export const attachMade = (id: string, { id: fileId, conversationId, path, name }: Made & Pick<MadeFile, "name">): void => addSources(id, [{ name, source: { type: "made", file: { id: fileId, conversationId, path } } }]);
/** A fork has copies of its own, which have other ids. */
async function madeIn(conversationId: string, file: Made): Promise<string> {
  if (file.conversationId === conversationId) return file.id;
  const found = (await call("files.list", { conversationId })).files.find((each) => each.path === file.path);
  if (!found) throw new RequestError("not-found", strings.files.gone);
  return found.id;
}

const changeFile = (id: string, key: number, change: Partial<DraftFile>): void => changeDraft(id, (draft) => ({ ...draft, files: draft.files.map((each) => (each.key === key ? { ...each, ...change } : each)) }));

/** The server learns about privacy when a file arrives, so a file that is already there is replaced. */
export function setPrivate(id: string, entry: DraftFile, isPrivate: boolean): void {
  forget(id, entry.uploaded);
  const next = { ...entry, private: isPrivate, uploaded: null, progress: 0 };
  changeFile(id, entry.key, next);
  if (!isUnsent(id)) void upload(id, next);
}

/** The model is shown a smaller copy of a large picture. Without one it is shown the original, so a failure here stops nothing. */
async function withSmallerCopy(id: string, file: File, uploaded: Attachment): Promise<Attachment> {
  if (uploaded.wantsView === undefined) return uploaded;
  const copy = await smallerCopy(file, uploaded.wantsView);
  return copy ? uploadPictureView(id, uploaded.id, copy).catch(() => uploaded) : uploaded;
}

async function upload(id: string, entry: DraftFile): Promise<Uploaded | null> {
  try {
    const { source } = entry;
    const uploaded = source.type === "file"
      ? await withSmallerCopy(id, source.file, await uploadFile(id, source.file, entry.private, (progress) => changeFile(id, entry.key, { progress })))
      : source.type === "made" ? await call("files.attach", { conversationId: id, id: await madeIn(id, source.file) })
        : await call("connectors.attachResource", { id: source.connectorId, uri: source.uri, conversationId: id });
    // Meanwhile the file may have been removed, or be on its way again with another privacy.
    if (fileIn(id, entry.key)?.private === entry.private) {
      changeFile(id, entry.key, { uploaded });
      // How many parts a resource has is known only now.
      if (partsOf(uploaded).length > 1 && partsIn(draftOf(drafts.get(), id)) > maxFiles) throw new RequestError("invalid", strings.attachments.tooMany);
    } else forget(id, uploaded);
    return uploaded;
  } catch (error) {
    if (fileIn(id, entry.key)?.private !== entry.private) return null;
    removeFile(id, entry.key);
    showToast("error", strings.attachments.failed(entry.name, explain(error)));
    return null;
  }
}

/** The last messages with files or a passage, or with nothing but comments, that were sent from this page, in case one is taken back while it waits. */
export const sentDrafts = createStore<Record<string, Draft>>({});
onLeft(() => sentDrafts.set({}));
/** A message with files can only be taken back where they were chosen. */
export const canTakeBack = ({ id, attachments }: QueuedMessage, own: Record<string, Draft>): boolean => attachments.length === 0 || own[id] !== undefined;
/** Takes back a message that the model has not read, and puts it in the message box. */
export const takeBack = (id: string, message: QueuedMessage, items: PanelItem[] = []): Promise<void | undefined> => attempt(async () => {
  for (;;) {
    try { await call("conversations.unsend", { id, eventId: message.id }); break; } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "disconnected" || session.get().phase === "signed-out") throw error;
      // Perhaps only the answer was lost, and then the message is nowhere but here. Asking twice does no harm.
      await new Promise((resolve) => { setTimeout(resolve, retryAfter); });
    }
  }
  putBack(id, sentDrafts.get()[message.id] ?? { text: message.text, files: [], about: aboutAgain(message.about, items) ?? undefined });
});
/** Before what was written meanwhile. Of two passages the one that was marked last stays. Not once the person has signed out: the next one at this page must not find it. */
const putBack = (id: string, draft: Draft): void => {
  if (session.get().phase === "signed-out") return;
  changeDraft(id, (current) => ({ text: current.text ? `${draft.text}\n${current.text}` : draft.text, files: [...draft.files, ...current.files], about: current.about ?? draft.about, fromLink: current.fromLink || draft.fromLink }));
};

/** Clears the draft at once and puts it back if the message could not be sent. The comments that wait go with it. What does not fit follows in messages of its own. */
export async function sendDraft(id: string): Promise<void> {
  const draft = draftOf(drafts.get(), id);
  changeDraft(id, () => emptyDraft);
  const [first, ...others] = takeComments(id);
  let went = await sendNow(id, draft, first);
  for (const part of others) went &&= await sendNow(id, emptyDraft, part);
  if (!went && first) await loadComments(id);
}
async function sendNow(id: string, draft: Draft, comments: string[] = []): Promise<boolean> {
  try {
    const attachments = draft.files.flatMap(({ uploaded }) => partsOf(uploaded));
    const { eventId } = await call("conversations.send", { id, text: draft.text, ...(attachments.length > 0 && { attachments }), ...(comments.length > 0 && { comments }), ...(draft.about && { about: draft.about.marked }) });
    // Without words of its own such a message says something that the person did not write.
    if (draft.files.length || draft.about || !draft.text.trim()) sentDrafts.set((all) => Object.fromEntries([...Object.entries(all), [eventId, draft]].slice(-maxFiles)));
    return true;
  } catch (error) {
    if (draft !== emptyDraft) putBack(id, draft);
    showToast("error", explain(error));
    return false;
  }
}

/** Sends what the person said aloud, and nothing of what they were writing. If it cannot be sent, it waits in the message box. With `parentId` a message that is there already is sent again. */
export async function sendSpoken(id: string, text: string, parentId?: string | null): Promise<string> {
  try {
    return (await call("conversations.send", { id, text, spoken: true, ...(parentId !== undefined && { parentId }) })).eventId;
  } catch (error) {
    if (parentId === undefined) keepSpoken(id, text);
    throw error;
  }
}
export const keepSpoken = (id: string, text: string): void => putBack(id, { text, files: [] });

/** With a `goal` the condition is the first message, and the work goes on until it holds. */
export const startChat = (options: Params<"conversations.create">, from: string = newChat, goal?: string): Promise<void> => sendIn(from, () => call("conversations.create", options), goal);
/** Sends the draft to a copy of the conversation and goes there. The original stays as it is, also when it is at work. */
export const sendToFork = (id: string, ownCopy = false): Promise<void> => sendIn(id, () => call("conversations.fork", { id, ...(ownCopy && { ownCopy }) }));

/** Moves the files of a chat that did not exist yet to the one that does now, where they wait for the next message. */
export function moveFiles(from: string, to: string): void {
  const { files } = draftOf(drafts.get(), from);
  changeDraft(from, (draft) => ({ ...draft, files: [] }));
  changeDraft(to, (draft) => ({ ...draft, files: [...draft.files, ...files] }));
  for (const entry of files) void upload(to, entry);
}

/** Sends a draft to a conversation that does not exist yet. It leaves its box at once, so it cannot be sent twice, and comes back if there will be none. */
async function sendIn(from: string, make: () => Promise<Conversation>, goal?: string): Promise<void> {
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
    const { about: marked } = draft;
    const text = goal ?? draft.text;
    // What waits in the box is a message like any other. The goal can only be set once it was sent.
    const wait = (rest: Omit<Draft, "text">): void => { putBack(id, { text, ...rest }); if (goal !== undefined) showToast("info", strings.goal.notSet); };
    // Its files are in the box already. Without its passage the message would say something else, so the person decides.
    const about = marked && await call("panel.list", { conversationId: id }).then((items) => aboutInFork(marked, items)).catch((error: unknown) => { wait({ files: [] }); throw error; });
    // The person may have gone on writing here meanwhile, and that stays in the box.
    const files = draftOf(drafts.get(), id).files.filter(({ key }) => own.has(key));
    // When a file was refused, the message waits in the composer so the user can decide what to do.
    if (results.includes(null) || files.some(({ uploaded }) => !uploaded)) return wait({ files: [], about });
    changeDraft(id, (current) => ({ ...current, files: current.files.filter(({ key }) => !own.has(key)) }));
    if ((await sendNow(id, { text, files, about })) && goal !== undefined) await call("conversations.setGoal", { id, goal });
  });
}
