import type { FileEntry, Result } from "@newharness/protocol";
import { useEffect, useReducer, useState } from "react";
import { RequestError, uploadIntoWorkspace } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { folderOf, inside, isBelow, joined, nameOf, touches } from "../workspaces/names.ts";
import { attempt, call, explain } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { askBeforeLeaving, whenLeft } from "./leaving.ts";
import { go, route } from "./route.ts";
import { serverInfo } from "./server-info.ts";
import { link, onLeft, onPushed, onSignedOut } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { dismissToast, showToast, toasts } from "./toasts.ts";
import { showPanel, view } from "./view.ts";

const words = strings.workfiles;
const largestFile = 200 * 1024 * 1024;
const mostAtOnce = 500;
const sentAtOnce = 3;
const secondsToUndo = 10;

/** Where the person is in the files of a workspace. It is kept while they go back and forth between the conversation and the panel. */
export type Place = { workspaceId: string; folder: string; file: string | null; line: number | null };
const place = createStore<Place | null>(null);
export const usePlace = (workspaceId: string): Place | null => useStore(place, (state) => (state?.workspaceId === workspaceId ? state : null));

/** Every way from one file or folder to another leads through here, and asks first when text would be lost. */
function goTo(next: Place, then?: () => void): void {
  const edit = fileEdit.get();
  const isLeft = edit !== null && isUnsaved(edit) && !(next.workspaceId === edit.workspaceId && next.file === edit.path);
  whenLeft(isLeft ? askAbout(edit) : null, () => { place.set(next); then?.(); });
}
export const showFolder = (workspaceId: string, folder: string): void => goTo({ workspaceId, folder, file: null, line: null });
export const showEntry = (workspaceId: string, path: string, line: number | null = null, then?: () => void): void => goTo({ workspaceId, folder: folderOf(path), file: path, line }, then);

/** Shows a file of a workspace: beside the conversation when that works there, otherwise on the workspace's own page. */
export function openFile(workspaceId: string, path: string, line?: number): void {
  showEntry(workspaceId, inside(path), line ?? null, () => {
    if (isBeside(workspaceId)) showPanel("workspace");
    else go({ screen: "workspaces", id: workspaceId });
  });
}
/** Whether the conversation on the screen works in this workspace. */
function isBeside(workspaceId: string): boolean {
  const at = route.get();
  return at.screen === "conversation" && conversations.get().byId[at.id]?.workspaceId === workspaceId;
}
/** What is open moves along with a file or folder that gets another path. With null it is closed, because it is gone. */
function follow(workspaceId: string, from: string, to: string | null): void {
  const at = place.get();
  const edit = fileEdit.get();
  if (edit?.workspaceId === workspaceId && isBelow(edit.path, from)) {
    // Text that is not saved stays on the screen, which then says that its file is gone.
    if (to === null && isUnsaved(edit)) return;
    if (to !== null) change(edit, { path: to + edit.path.slice(from.length) });
  }
  if (at?.workspaceId !== workspaceId || at.file === null || !isBelow(at.file, from)) return;
  if (to === null) showFolder(workspaceId, at.folder);
  // The list stays where the person is looking.
  else place.set({ ...at, file: to + at.file.slice(from.length) });
}

/** Many files can change within a moment. Whoever shows some of them looks again once. */
const pause = 150;
const changed = new Map<string, string[] | null>();
const lookers = new Set<(workspaceId: string, paths: readonly string[]) => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
onPushed((event) => {
  if (event.type !== "workspace.files") return;
  const before = changed.get(event.id);
  // No paths at all mean that anything may have changed.
  changed.set(event.id, before === null || event.paths.length === 0 ? null : [...(before ?? []), ...event.paths]);
  timer ??= setTimeout(() => {
    timer = undefined;
    const all = [...changed];
    changed.clear();
    for (const [id, paths] of all) for (const look of lookers) look(id, paths ?? []);
  }, pause);
});

/** A number that rises whenever this file or folder may be another by now. */
export function useChanges(workspaceId: string, path: string): number {
  const [count, again] = useReducer((before: number) => before + 1, 0);
  useEffect(() => {
    const look = (id: string, paths: readonly string[]): void => { if (id === workspaceId && touches(path, paths)) again(); };
    lookers.add(look);
    return () => void lookers.delete(look);
  }, [workspaceId, path]);
  return count;
}

export type Loaded<T> = { value: T | null; problem: string | null; /** There is nothing at this path. */ isGone: boolean; /** Commands change files without a word, so each look is a new one. */ looked: number; /** When it was asked for. */ asked: number };
/** Asks for something about a path, and again whenever it may have changed or the connection is back. What was there stays meanwhile. */
function useLoaded<T>(workspaceId: string, path: string, version: number, ask: (id: string, path: string) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ value: null, problem: null, isGone: false, looked: 0, asked: 0 });
  const changes = useChanges(workspaceId, path);
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!online) return undefined;
    let wanted = true;
    const asked = performance.now();
    ask(workspaceId, path).then((value) => wanted && setState({ value, problem: null, isGone: false, looked: Date.now(), asked }), (error: unknown) => {
      if (wanted && !(error instanceof RequestError && error.code === "disconnected")) setState({ value: null, problem: explain(error), isGone: error instanceof RequestError && error.code === "not-found", looked: 0, asked });
    });
    return () => { wanted = false; };
  }, [ask, workspaceId, path, version, changes, online]);
  return state;
}
const askFolder = async (id: string, path: string): Promise<FileEntry[]> => (await call("workspaces.files", { id, path })).map((entry) => ({ ...entry, path: inside(entry.path) }));
const askFile = (id: string, path: string): Promise<Result<"workspaces.file">> => call("workspaces.file", { id, path });
/** `version` is that of the workspace. */
export const useFolder = (id: string, path: string, version: number): Loaded<FileEntry[]> => useLoaded(id, path, version, askFolder);
export const useFile = (id: string, path: string, version: number): Loaded<Result<"workspaces.file">> => useLoaded(id, path, version, askFile);

/** The one question about files that is open. It belongs to no panel, because what asks goes on when its panel is closed. */
export type Question = { title: string; text: string; action: string; danger: boolean; cancel?: string; /** Off for what can be answered without the server. */ needsServer?: boolean };
export const question = createStore<(Question & { answer: (yes: boolean) => void }) | null>(null);
let asked: Promise<unknown> = Promise.resolve();
export function askPerson(open: Question): Promise<boolean> {
  const answered = asked.then(() => {
    // Whoever was asked may have signed out while another question was open.
    if (!link.get().ready) return false;
    return new Promise<boolean>((resolve) => question.set({ ...open, answer: (yes) => { question.set(null); resolve(yes); } }));
  });
  asked = answered;
  return answered;
}
onLeft(() => { if (!hasUnsavedFile()) place.set(null); question.get()?.answer(false); });

type Answers = { evenIfHelper?: true; evenIfActsLater?: true; everything?: true; forGood?: true };
type Open = { ask: Question; answers: Answers };
/** Sends a request again with each answer the person gives. Null when they say no. */
async function asking<T>(send: (answers: Answers) => Promise<T>, open: (result: T) => Open | null): Promise<T | null> {
  let answers: Answers = {};
  for (;;) {
    const result = await send(answers);
    const next = open(result);
    if (!next) return result;
    if (!(await askPerson(next.ask))) return null;
    answers = { ...answers, ...next.answers };
  }
}
type Verb = keyof typeof words.verbs;
/** The two questions that every change can meet. */
function common(reason: string, verb: Verb, name: string): Open | null {
  const answers: Answers | null = reason === "acts-later" ? { evenIfActsLater: true } : reason === "helper" ? { evenIfHelper: true } : null;
  const action = words.verbs[verb];
  return answers && { ask: { title: words.ask(action, name), text: words.anyway(answers.evenIfHelper ? words.helper : words.actsLater, action), action, danger: true }, answers };
}

/** All of these throw what goes wrong, so that a dialog can say it. "exists": nothing was done, because the name is taken. */
export type Done = "done" | "exists" | "cancelled";

export async function makeFile(id: string, path: string): Promise<Done> {
  const result = await asking((answers) => call("workspaces.saveFile", { id, path, text: "", base: null, ...answers }), (answer) => (answer.saved ? null : common(answer.reason, "create", nameOf(path))));
  if (!result) return "cancelled";
  if (!result.saved) return "exists";
  showEntry(id, path);
  return "done";
}
export const makeFolder = (id: string, path: string): Promise<unknown> => call("workspaces.makeFolder", { id, path });

export async function moveEntry(id: string, from: string, to: string, verb: "rename" | "move"): Promise<Done> {
  const result = await asking((answers) => call("workspaces.move", { id, from, to, ...answers }), (answer) => (answer.moved ? null : common(answer.reason, verb, nameOf(from))));
  if (!result) return "cancelled";
  if (!result.moved) return "exists";
  follow(id, from, to);
  const text = verb === "rename" ? words.renamed(from, nameOf(to)) : words.moved(from, folderOf(to) || strings.workspaces.root);
  offerUndo(text, id, result.act, () => follow(id, to, from));
  return "done";
}

export async function removeEntry(id: string, { path, kind }: Pick<FileEntry, "path" | "kind">): Promise<Done> {
  const name = nameOf(path);
  const result = await asking((answers) => call("workspaces.remove", { id, path, ...answers }), (answer): Open | null => {
    if (answer.removed) return null;
    const { reason, files } = answer;
    const title = kind === "folder" && files > 0 ? words.holdsFiles(files) : words.ask(words.remove, name);
    if (reason === "holds-files") return { ask: { title, text: words.canUndo(path), action: words.remove, danger: true }, answers: { everything: true } };
    if (reason === "too-large" || reason === "no-room") return { ask: { title, text: words[reason === "too-large" ? "tooLarge" : "noRoom"], action: words.forGood, danger: true }, answers: { everything: true, forGood: true } };
    return common(reason, "remove", name);
  });
  if (!result?.removed) return "cancelled";
  follow(id, path, null);
  if (result.act === null) showToast("info", words.removedForGood(path));
  else offerUndo(words.removed(path), id, result.act);
  return "done";
}

/** False when the person says no. */
export async function undoAct(id: string, act: string): Promise<boolean> {
  const result = await asking(({ forGood }) => call("workspaces.undoFile", { id, act, ...(forGood && { forGood }) }), (answer) => (answer.undone ? null
    : { ask: { title: words.undoTitle, text: answer.reason === "too-large" ? words.undoTooLarge : words.undoNoRoom, action: words.undo, danger: true }, answers: { forGood: true } }));
  if (result) showToast("info", words.undone);
  return result !== null;
}
function offerUndo(text: string, id: string, act: string, then?: () => void): void {
  const undo = async (): Promise<void> => { if (await undoAct(id, act)) then?.(); };
  showToast("info", text, { label: words.undo, run: () => void attempt(undo) }, undefined, secondsToUndo);
}

/**
 * What the person writes in the file that is open. There is one at a time, because every way to another leads through a question while it is not saved.
 * It is kept here and not in the editor, so that it outlives a session that ends and a file that gets another name.
 */
export type FileEdit = {
  /** Stays the same when the file gets another name or is saved. */
  opening: number;
  workspaceId: string; path: string; text: string;
  /** What the text began from, as an editor has it, and the hash of the file it was. */
  base: string; hash: string;
  /** How the file was written: with a byte order mark, with the line ends of Windows, or with both kinds. */
  mark: boolean; windows: boolean; mixed: boolean;
  /** The person has agreed, for as long as the file is open, to change one that acts later. */
  mayActLater: boolean;
  isSaving: boolean; problem: string | null;
  /** The file is another by now. The text is null when it cannot be edited here. */
  theirs: { text: string | null; hash: string } | null;
  isGone: boolean;
  changedBy: "person" | "assistant" | "command" | null;
  /** When the server last answered a save. */
  answeredAt: number;
};
export const fileEdit = createStore<FileEdit | null>(null);
const largestText = 1_000_000;
/** As every editor has a text: without a byte order mark, and with lines that end in one way. */
const asEdited = (text: string): string => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
export const isUnsaved = ({ text, base, theirs, isGone }: FileEdit): boolean => text !== base || theirs !== null || isGone;
export const hasUnsavedFile = (): boolean => { const edit = fileEdit.get(); return edit !== null && isUnsaved(edit); };
export const unsavedPaths = (): string[] => { const edit = fileEdit.get(); return edit && isUnsaved(edit) ? [edit.path] : []; };
const isOf = (edit: FileEdit | null, workspaceId: string, path: string): edit is FileEdit => edit?.workspaceId === workspaceId && edit.path === path;
export const useFileEdit = (workspaceId: string, path: string): FileEdit | null => useStore(fileEdit, (edit) => (isOf(edit, workspaceId, path) ? edit : null));

let openings = 0;
/** Whatever comes later than the file was closed changes nothing. */
function change({ opening }: Pick<FileEdit, "opening">, next: Partial<FileEdit>): void {
  fileEdit.set((now) => (now?.opening === opening ? { ...now, ...next } : now));
}
export const writeFile = (edit: FileEdit, text: string): void => change(edit, { text });

type Looked = Result<"workspaces.file">;
function begin(workspaceId: string, path: string, text: string, hash: string): FileEdit {
  const windows = text.split("\r\n").length - 1;
  const others = text.replaceAll("\r\n", "").split(/[\r\n]/).length - 1;
  const edited = asEdited(text);
  return {
    opening: ++openings, workspaceId, path, text: edited, base: edited, hash, mark: text.startsWith("\uFEFF"), windows: windows > others, mixed: (windows > 0 && others > 0) || /\r(?!\n)/.test(text),
    mayActLater: false, isSaving: false, problem: null, theirs: null, isGone: false, changedBy: null, answeredAt: 0,
  };
}
/** What the server last said about the open file. Text that is not saved stays as it is, whatever happened to the file. */
export function fileLooked(workspaceId: string, path: string, { value, isGone, asked }: Pick<Loaded<Looked>, "value" | "isGone" | "asked">): void {
  const edit = fileEdit.get();
  const text = value?.editable && value.text !== null ? value.text : null;
  const fresh = text !== null && value?.hash !== undefined ? begin(workspaceId, path, text, value.hash) : null;
  if (!isOf(edit, workspaceId, path)) { if (fresh && !hasUnsavedFile()) fileEdit.set(fresh); return; }
  // What was asked before the last save may tell of what that replaced. Another answer is on its way.
  if (edit.isSaving || asked < edit.answeredAt) return;
  const { opening, mayActLater } = edit;
  if (!isUnsaved(edit)) {
    if (value?.hash !== edit.hash) fileEdit.set(fresh && { ...fresh, opening, mayActLater });
  } else if (isGone) change(edit, { isGone: true, theirs: null });
  // Also what was saved although its answer was lost.
  else if (fresh && fresh.base === edit.text) fileEdit.set({ ...fresh, opening, mayActLater });
  else if (value) change(edit, { isGone: false, ...(edit.theirs && value.hash !== undefined && { theirs: { text: fresh?.base ?? null, hash: value.hash } }) });
}
/** The file is no longer shown. What is not saved stays: then nobody was asked, for example because the session ended. */
export function fileClosed(workspaceId: string, path: string): void {
  fileEdit.set((edit) => (isOf(edit, workspaceId, path) && !isUnsaved(edit) && !edit.isSaving ? null : edit));
}

/** Saves the open file. With `theirs` or after it was deleted, the person has seen that and saves all the same. */
export async function saveFile(): Promise<void> {
  const edit = fileEdit.get();
  if (!edit || edit.isSaving || !isUnsaved(edit)) return;
  const { workspaceId: id, path, text, theirs, isGone, mark, windows } = edit;
  if (text.length > largestText) return change(edit, { problem: words.edit.tooLong });
  change(edit, { isSaving: true, problem: null });
  let { mayActLater } = edit;
  let next: Partial<FileEdit> = {};
  // The server keeps the line ends of a file that is there. One that is gone has to bring its own.
  const sent = isGone ? (mark ? "\uFEFF" : "") + (windows ? text.replaceAll("\n", "\r\n") : text) : text;
  try {
    const result = await asking((answers) => {
      mayActLater ||= answers.evenIfActsLater === true;
      return call("workspaces.saveFile", { id, path, text: sent, base: isGone ? null : (theirs?.hash ?? edit.hash), ...answers, ...(mayActLater && { evenIfActsLater: true }) });
    }, (answer) => (answer.saved ? null : common(answer.reason, "save", nameOf(path))));
    if (result?.saved) next = { base: text, hash: result.hash, mixed: false, theirs: null, isGone: false, changedBy: null };
    else if (result?.reason === "gone") next = { isGone: true, theirs: null };
    else if (result && result.hash !== null) next = { isGone: false, theirs: { text: result.current === null ? null : asEdited(result.current), hash: result.hash } };
  } catch (error) {
    next = { problem: error instanceof RequestError && error.code === "disconnected" ? strings.items.edit.offline : explain(error) };
  }
  change(edit, { isSaving: false, answeredAt: performance.now(), mayActLater, ...next });
}
/** Gives up the person's text for what the file holds now. False when that cannot be edited, so that it has to be looked at anew. */
export function takeTheirs(): boolean {
  const edit = fileEdit.get();
  if (!edit?.theirs) return true;
  const { text, hash } = edit.theirs;
  fileEdit.set(text === null ? null : { ...edit, text, base: text, hash, mixed: false, theirs: null, problem: null, changedBy: null });
  return text !== null;
}
export function undoMyChanges(): void {
  const edit = fileEdit.get();
  if (!edit) return;
  const { path, text, base } = edit;
  change(edit, { text: base, problem: null });
  const bringBack = (): void => { const now = fileEdit.get(); if (now?.opening === edit.opening && now.text === base) change(now, { text }); };
  showToast("info", words.edit.undoneAll(path), { label: words.edit.bringBack, run: bringBack }, undefined, secondsToUndo);
}
/** Closes a file that is gone, and with it what was written in it. */
export function closeLostFile({ workspaceId, path }: FileEdit): void {
  fileEdit.set(null);
  showFolder(workspaceId, folderOf(path));
}
/** The workspace was deleted, so there is nothing left to ask about. */
export function forgetWorkspace(id: string): void {
  fileEdit.set((edit) => (edit?.workspaceId === id ? null : edit));
}

let leaving: Promise<boolean> | null = null;
/** Asks once, however many ways lead away from the file meanwhile. With "Leave" the text is given up. */
function askAbout({ path }: FileEdit): Promise<boolean> {
  leaving ??= askPerson({ title: words.edit.leaveTitle, text: words.edit.leaveText(path), action: words.edit.leave, cancel: words.edit.stay, danger: true, needsServer: false }).then((yes) => {
    leaving = null;
    if (yes) fileEdit.set(null);
    return yes;
  });
  return leaving;
}
askBeforeLeaving((way) => {
  const edit = fileEdit.get();
  if (!edit || !isUnsaved(edit)) return null;
  const { workspaceId } = edit;
  const at = route.get();
  const isInPanel = view.get().panel === "workspace" && isBeside(workspaceId);
  // Text that is on no screen now is not lost by going anywhere.
  if (!isInPanel && !(at.screen === "workspaces" && at.id === workspaceId)) return null;
  // The page of the workspace shows the same file.
  if (way !== "panel" && way.screen === "workspaces" && way.id === workspaceId) return null;
  if (isInPanel ? way !== "panel" && way.screen === "conversation" && at.screen === "conversation" && way.id === at.id : way === "panel") return null;
  return askAbout(edit);
});

onPushed((event) => {
  const edit = fileEdit.get();
  if (event.type === "workspace.files" && edit?.workspaceId === event.id && touches(edit.path, event.paths.map(inside))) change(edit, { changedBy: event.by });
});
/** The browser asks before the page is closed. */
const askBeforeClosing = (event: BeforeUnloadEvent): void => event.preventDefault();
fileEdit.subscribe(() => {
  if (hasUnsavedFile()) addEventListener("beforeunload", askBeforeClosing);
  else removeEventListener("beforeunload", askBeforeClosing);
});

// Text belongs to who wrote it. A session can end without the person, and then it waits for them to sign in again.
let writer = "";
let waitingToast: number | null = null;
onSignedOut(() => fileEdit.set(null));
onLeft(() => {
  if (!hasUnsavedFile()) return fileEdit.set(null);
  showToast("error", strings.items.edit.leftSignedOut);
  waitingToast = toasts.get().list.at(-1)?.id ?? null;
});
serverInfo.subscribe(() => {
  const user = serverInfo.get().info?.user.id;
  if (user === undefined) return;
  if (waitingToast !== null) dismissToast(waitingToast);
  waitingToast = null;
  if (writer !== "" && writer !== user) { fileEdit.set(null); place.set(null); }
  writer = user;
});

/** How far the files are that are being added now. */
export const adding = createStore<{ done: number; of: number } | null>(null);
type Reason = "exists" | "acts-later" | "helper";
const answerTo = { exists: "replace", "acts-later": "evenIfActsLater", helper: "evenIfHelper" } as const;
type Adding = { file: File; path: string; answers: (typeof answerTo)[Reason][] };
const isReason = (reason: string | null): reason is Reason => reason !== null && reason in answerTo;

const aboutAdding = (reason: Reason, names: string[]): Question => ({
  title: reason === "exists" ? words.replaceTitle : words.addTitle, action: reason === "exists" ? words.replace : words.verbs.add, danger: true,
  text: reason === "exists" ? (names.length === 1 ? words.replaceOne(names[0] ?? "") : words.replaceMany(names)) : reason === "helper" ? words.addHelper(names) : words.addActsLater(names),
});

/** Adds files to a folder. What needs an answer waits until the others are there, and is then asked about together. `folders` are the names of folders that were among them. */
export async function addFiles(id: string, folder: string, files: readonly File[], folders: readonly string[] = []): Promise<void> {
  if (adding.get()) return showToast("error", words.addingNow);
  if (files.length > mostAtOnce) return showToast("error", words.tooMany);
  const problems = [...folders.map(words.isFolder), ...files.filter(({ size }) => size > largestFile).map(({ name }) => words.tooLargeToAdd(name))];
  let next: Adding[] = files.filter(({ size }) => size <= largestFile).map((file) => ({ file, path: joined(folder, file.name), answers: [] }));
  const of = next.length;
  let added = 0;
  let unsent = 0;
  adding.set({ done: 0, of });
  try {
    while (next.length > 0) {
      const waiting: Record<Reason, Adding[]> = { "acts-later": [], helper: [], exists: [] };
      const queue = next.values();
      let isLost = false;
      await Promise.all(Array.from({ length: sentAtOnce }, async () => {
        for (const each of queue) {
          if (isLost) { unsent++; continue; }
          try {
            await uploadIntoWorkspace(id, each.path, each.file, each.answers);
            adding.set({ done: ++added, of });
          } catch (error) {
            if (error instanceof RequestError && isReason(error.reason)) waiting[error.reason].push(each);
            else if (error instanceof RequestError && error.code === "disconnected") { isLost = true; unsent++; }
            else problems.push(error instanceof RequestError && error.message.startsWith(each.file.name) ? error.message : words.notAdded(each.file.name, explain(error)));
          }
        }
      }));
      next = [];
      for (const reason of ["acts-later", "helper", "exists"] as const) {
        const group = waiting[reason];
        if (group.length > 0 && !isLost && (await askPerson(aboutAdding(reason, group.map(({ file }) => file.name))))) next.push(...group.map((each) => ({ ...each, answers: [...each.answers, answerTo[reason]] })));
        else if (isLost) unsent += group.length;
      }
    }
  } finally { adding.set(null); }
  if (unsent > 0) problems.unshift(words.cutOff(unsent));
  if (problems.length > 0) showToast("error", [...problems.slice(0, 3), ...(problems.length > 3 ? [words.andMore(problems.length - 3)] : [])].join(" "));
  if (added > 0) showToast("info", words.added(added, folder || strings.workspaces.root));
}
