import type { FileEntry, Result } from "@newharness/protocol";
import { useEffect, useReducer, useState } from "react";
import { RequestError, uploadIntoWorkspace } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { folderOf, inside, isBelow, joined, nameOf, touches } from "../workspaces/names.ts";
import { attempt, call, explain } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { go, route } from "./route.ts";
import { link, onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { showToast } from "./toasts.ts";
import { showPanel } from "./view.ts";

const words = strings.workfiles;
const largestFile = 200 * 1024 * 1024;
const mostAtOnce = 500;
const sentAtOnce = 3;
const secondsToUndo = 10;

/** Where the person is in the files of a workspace. It is kept while they go back and forth between the conversation and the panel. */
export type Place = { workspaceId: string; folder: string; file: string | null; line: number | null };
const place = createStore<Place | null>(null);
export const usePlace = (workspaceId: string): Place | null => useStore(place, (state) => (state?.workspaceId === workspaceId ? state : null));

/** Every way from one file or folder to another leads through here. */
const goTo = (next: Place): void => place.set(next);
export const showFolder = (workspaceId: string, folder: string): void => goTo({ workspaceId, folder, file: null, line: null });
export const showEntry = (workspaceId: string, path: string, line: number | null = null): void => goTo({ workspaceId, folder: folderOf(path), file: path, line });

/** Shows a file of a workspace: beside the conversation when that works there, otherwise on the workspace's own page. */
export function openFile(workspaceId: string, path: string, line?: number): void {
  showEntry(workspaceId, inside(path), line ?? null);
  const at = route.get();
  if (at.screen === "conversation" && conversations.get().byId[at.id]?.workspaceId === workspaceId) showPanel("workspace");
  else go({ screen: "workspaces", id: workspaceId });
}
/** What is open moves along with a file or folder that gets another path. With null it is closed, because it is gone. */
function follow(workspaceId: string, from: string, to: string | null): void {
  const at = place.get();
  if (at?.workspaceId !== workspaceId || at.file === null || !isBelow(at.file, from)) return;
  if (to === null) showFolder(workspaceId, at.folder);
  // The list stays where the person is looking.
  else goTo({ ...at, file: to + at.file.slice(from.length) });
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

export type Loaded<T> = { value: T | null; problem: string | null; /** Commands change files without a word, so each look is a new one. */ looked: number };
/** Asks for something about a path, and again whenever it may have changed or the connection is back. What was there stays meanwhile. */
function useLoaded<T>(workspaceId: string, path: string, version: number, ask: (id: string, path: string) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ value: null, problem: null, looked: 0 });
  const changes = useChanges(workspaceId, path);
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!online) return undefined;
    let wanted = true;
    ask(workspaceId, path).then((value) => wanted && setState({ value, problem: null, looked: Date.now() }), (error: unknown) => {
      if (wanted && !(error instanceof RequestError && error.code === "disconnected")) setState({ value: null, problem: explain(error), looked: 0 });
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
export type Question = { title: string; text: string; action: string; danger: boolean };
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
onLeft(() => { place.set(null); question.get()?.answer(false); });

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
