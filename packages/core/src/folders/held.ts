import type { CommandStatus, FileChange, Workspace as WorkspaceInfo } from "@newharness/protocol";
import type { HeldFolder, HolderCall, HolderResult } from "@newharness/protocol/holder";
import type { StoredConversation } from "../conversation/store.ts";
import { HolderError, type OnAnswer } from "../devices/calls.ts";
import { devicesOf, type LinkedDevice } from "../devices/devices.ts";
import { UserError } from "../errors.ts";
import { oneLine } from "../notices/texts.ts";
import { rootOf } from "../online/root.ts";
import type { Services } from "../server/services.ts";
import { sha256 } from "../storage/ids.ts";
import type { ToolContext } from "../tools/tool.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { CommandsOf, EngineSource } from "../workspace/engines/engine.ts";
import { changedSince, FileError } from "../workspace/files.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { DeviceQuestions } from "./device-questions.ts";
import { HeldEngine } from "./held-engine.ts";
import { HeldWorkspace } from "./held-workspace.ts";

/*
 * Folders that lie on a person's own computer. The files stay there: the server asks the computer for each thing, and the computer decides and asks its
 * person. Nothing here decides in its place, and nobody but the person who added the computer gets to one of its folders.
 */

/** What is written down of such a folder: what its computer said last. */
export type HeldStored = Pick<HeldFolder, "paused" | "mode" | "undo" | "commands" | "git" | "place" | "move"> & {
  deviceId: string; folderId: string; deviceName: string; instructionFiles: string[];
  /** Whether its person lets questions about it be answered in the browser too. Absent for one from before that was known, and then they do not. */
  answersFromWeb?: boolean;
  /** The computer does not link it any more. */
  gone: boolean;
};
export type HeldState = NonNullable<WorkspaceInfo["held"]>["state"];
/** `conversationId`: whose work it is for. Null: a person looks at files, and then nothing can be changed. */
export type HeldAbout = {
  conversationId: string | null; signal?: AbortSignal | undefined; onOutput?: ((text: string) => void) | undefined;
  /** A person does this themselves in the web page, so it belongs to no reply. */
  byPerson?: boolean;
  /** The answer, with the computer whose streams it can name. */
  onAnswer?: (device: LinkedDevice, ...given: Parameters<OnAnswer>) => ReturnType<OnAnswer>;
};

export const heldWords = {
  gone: "This folder is no longer linked.", there: (name: string) => `Do this on ${name}.`, paused: (name: string) => `This folder is paused on ${name}.`, away: (name: string) => `${name} is not connected.`,
  awayFile: (name: string) => `${name} is not connected, so this did not run. Tell the user.`, awayCommand: (name: string) => `${name} is not connected, so this command did not run. Tell the user.`,
  lost: (name: string) => `[The connection to ${name} was lost while this ran, so its result is unknown. Check before running it again.]`,
  noCopy: "A folder on a computer cannot be copied here.",
  planned: "Plan mode is on: nothing is changed and no command is run. Finish the plan and ask the user to approve it.",
};
const commands: ReadonlySet<string> = new Set(["run", "start"] satisfies HolderCall["do"][]);
const changes: ReadonlySet<string> = new Set(["writeText", "makeFolder", "move", "remove"] satisfies HolderCall["do"][]);
/** All that a person who looks at files can ask for. */
const looks: ReadonlySet<string> = new Set(["readText", "readBytes", "exists", "list", "hash", "search"] satisfies HolderCall["do"][]);
/** The name of a call's folder that stands for the browser window of the desktop app. */
const browser = "browser";
/** How often work that waits looks whether its computer is back. */
const looksAgain = 2000;
const mostChanges = 5000;
const mostTurns = 2000;

const letters = "0123456789abcdefghjkmnpqrstvwxyz";
/** Always the same for one folder of one computer, so that conversations find it again. It has the form of every other id. */
export const heldId = (deviceId: string, folderId: string): string => [...Buffer.from(sha256(`held ${deviceId} ${folderId}`), "hex").subarray(0, 22)].map((byte) => letters[byte % letters.length]).join("");

/** What came in a stream, up to `most` bytes. It is over with the connection, and then this fails. */
export async function collect(device: LinkedDevice, stream: number, most: number): Promise<{ bytes: Buffer; more: boolean }> {
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for await (const part of device.streamAt(stream).read()) {
      parts.push(part);
      bytes += part.length;
      if (bytes > most) break;
    }
  } catch { throw new HolderError("failed", `${device.name} did not send all of it. Try again.`); }
  return { bytes: Buffer.concat(parts).subarray(0, most), more: bytes > most };
}
/** Waits for something that others wait for too, so that only this one stops waiting. */
function within<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  // Whoever stops waiting does not hear how it ended, and nobody else has to.
  work.catch(() => undefined);
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => { reject(signal.reason as Error); };
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => { signal.removeEventListener("abort", abort); });
  });
}
/** What the computer said, for whoever asked. A refusal is passed on in its own words. */
function inWords(error: unknown, { name, online }: LinkedDevice, call: HolderCall, forPerson: boolean): unknown {
  if (!(error instanceof HolderError)) return error;
  const { problem } = error, message = error.message || `${name} could not do this.`;
  switch (problem) {
    case "refused": return new UserError("refused", message);
    case "changed": return "path" in call && call.path !== undefined ? changedSince(call.path) : new UserError("conflict", message);
    case "not-found": return new UserError("not-found", message);
    case "invalid": return new UserError("invalid", message);
    case "cancelled": return new UserError("conflict", "This was stopped.");
    case "interrupted": return new UserError("unavailable", commands.has(call.do) ? heldWords.lost(name) : changes.has(call.do) && "path" in call ? `The change to ${call.path} may not have been made. Read it again.` : message);
    case "unavailable": if (!online) return awayError(name, call, forPerson);
  }
  return new UserError("unavailable", message);
}
const awayError = (name: string, call: HolderCall, forPerson: boolean) => new UserError("unavailable", forPerson ? heldWords.away(name) : commands.has(call.do) ? heldWords.awayCommand(name) : heldWords.awayFile(name));
/** A path in a list of changes, as the rest of the app has it. Undefined for one that names no file of the folder. */
function plainPath(path: string): string | undefined {
  const inner = path.replace(/^\/workspace\//, "");
  return inner && inner.length <= 1000 && !/[\p{Cc}\u2028\u2029]/u.test(inner) && !inner.split("/").some((step) => ["", ".", ".."].includes(step)) ? inner : undefined;
}

export class HeldFolders {
  readonly #s: Services;
  /** The message whose turn a computer was told of last, by workspace and conversation. */
  readonly #turns = new Map<string, { eventId: string; told: Promise<void> }>();
  /** What the computers ask their person meanwhile. */
  readonly questions: DeviceQuestions;
  constructor(s: Services) {
    this.#s = s;
    this.questions = new DeviceQuestions(s, (space, workspaceId) => {
      const held = this.of(space, workspaceId);
      return held?.answersFromWeb === true && this.where(space, held).state === "online";
    });
  }

  /** Takes over what a computer says of its folders. Only for the person it belongs to. An entry is written only when something about it is different. */
  update(space: UserSpace, deviceId: string, folders: readonly HeldFolder[]): void {
    const { workspaceManager: manager } = this.#s;
    const devices = devicesOf(this.#s);
    const device = devices.owned(space.id, deviceId);
    if (!device) return;
    const before = devices.heldRows(deviceId);
    const named = new Set<string>([browser]);
    let isNew = false;
    for (const folder of folders) {
      if (named.has(folder.id)) continue;
      named.add(folder.id);
      const known = before.get(folder.id);
      // Its entry was removed here, and the computer has not let go of the folder since.
      if (known?.removed || (!known && !devices.noteHeld(deviceId, folder.id, space.id))) continue;
      const id = heldId(deviceId, folder.id);
      const isThere = manager.has(space, id);
      const { commands: { engine, reason, background, network }, git } = folder;
      const runs = engine !== "none";
      const changed = manager.putHeld(space, id, {
        name: oneLine(folder.name, 60) || "Folder", trusted: folder.trusted,
        held: {
          deviceId, folderId: folder.id, deviceName: device.name, gone: false, paused: folder.paused, mode: folder.mode, undo: folder.undo, answersFromWeb: folder.answersFromWeb, place: folder.place, move: folder.move,
          commands: { engine, reason: oneLine(reason, 300), background: runs && background, network: runs && network }, git: git && { ...git, branch: oneLine(git.branch, 200) },
          instructionFiles: folder.trusted ? folder.instructionFiles.map((name) => oneLine(name, 200)).filter(Boolean) : [],
        },
      });
      // A conversation from before can have looked for it while there was no entry.
      if (!isThere) this.#closeWork(space, id);
      isNew ||= changed;
      if (changed) this.questions.lookAgain(space, id);
    }
    for (const [folderId, { removed }] of before) {
      if (named.has(folderId)) continue;
      if (removed) { devices.noteHeld(deviceId, folderId, space.id); continue; }
      const id = heldId(deviceId, folderId), held = this.of(space, id);
      if (!held || held.gone) continue;
      manager.putHeld(space, id, { name: manager.name(space, id), trusted: false, held: { ...held, gone: true, instructionFiles: [] } });
      this.#closeWork(space, id);
      this.questions.lookAgain(space, id);
      isNew = true;
    }
    if (isNew) this.#s.bus.toUser(space.id, { type: "workspaces.changed" });
  }
  #closeWork(space: UserSpace, workspaceId: string): void {
    for (const conversation of [...space.conversations.all(), ...space.incognitoConversations()]) {
      if (conversation.workspaceId === workspaceId) void this.#s.workspaces.close(conversation.id).catch((error: unknown) => { this.#s.config.log(`Work in a linked folder: ${String(error)}`); });
    }
  }
  /** The person removed the entry. The computer is not told, and nothing happens in the folder. */
  removed(space: UserSpace, id: string): void {
    const held = this.of(space, id);
    const devices = devicesOf(this.#s);
    if (held && !held.gone && devices.owned(space.id, held.deviceId)) devices.noteHeld(held.deviceId, held.folderId, space.id, true);
  }
  /** A computer came, went, or got another name: whoever has a folder on it sees that at the folder too. */
  tell(space: UserSpace, deviceId: string): void {
    if (this.#s.workspaceManager.allHeld(space).some((held) => held.deviceId === deviceId)) this.#s.bus.toUser(space.id, { type: "workspaces.changed" });
  }

  of(space: UserSpace, workspaceId: string): HeldStored | undefined { return this.#s.workspaceManager.heldOf(space, workspaceId); }
  /** The computer as it is called now, and whether the folder can be used. Asks nothing of the computer. */
  where(space: UserSpace, { deviceId, deviceName, gone, paused }: HeldStored): { name: string; state: HeldState } {
    const device = devicesOf(this.#s).owned(space.id, deviceId);
    return { name: device?.name ?? deviceName, state: gone || !device ? "gone" : !device.online ? "away" : paused ? "paused" : "online" };
  }
  /** The folder of a conversation's workspace, if it lies on a computer. */
  #work(space: UserSpace, { kind, workspaceId }: Pick<StoredConversation, "kind" | "workspaceId">): { id: string; held: HeldStored } | undefined {
    const held = kind === "agent" && workspaceId !== null ? this.of(space, workspaceId) : undefined;
    return held && workspaceId !== null ? { id: workspaceId, held } : undefined;
  }
  isHeld(space: UserSpace, conversationId: string): boolean { return this.#work(space, space.conversation(conversationId)) !== undefined; }
  /** Refuses a message for work in a folder that cannot be reached, before anything of it begins. */
  needReady(space: UserSpace, conversationId: string): void {
    const work = this.#work(space, space.conversation(conversationId));
    if (!work) return;
    const { name, state } = this.where(space, work.held);
    if (state === "away") throw new UserError("unavailable", `${name} is not connected. Open the app there, then send it again.`);
    if (state === "paused") throw new UserError("unavailable", `${heldWords.paused(name)} Resume it there, then send it again.`);
    if (state === "gone") throw new UserError("unavailable", heldWords.gone);
  }
  /** A job waits while the computer with its folder is away. All other work goes on, and is told so when it needs the computer. */
  async connected(space: UserSpace, conversationId: string, doing: string, ask: ToolContext["ask"], signal: AbortSignal): Promise<void> {
    for (;;) {
      if (signal.aborted) return;
      const work = this.#work(space, space.conversation(conversationId));
      const at = work && this.where(space, work.held);
      if (!work || at?.state !== "away" || this.#jobOf(space, conversationId) === null) return;
      const changed = new AbortController();
      const look = setInterval(() => { try { const now = this.of(space, work.id); if (now && this.where(space, now).state === "away") return; } catch { /* It is asked again below. */ } changed.abort(); }, looksAgain);
      try {
        // It is never carried out here instead, whatever the answer says.
        const answer = await ask({ kind: "device", title: heldWords.away(at.name), device: { id: work.held.deviceId, name: at.name }, command: doing.slice(0, 2000), here: null }, changed.signal);
        if (answer.kind !== "device" || !answer.here) return;
      } catch (error) {
        if (signal.aborted || !changed.signal.aborted) throw error;
      } finally { clearInterval(look); }
    }
  }
  #jobOf(space: UserSpace, conversationId: string): string | null { return this.#s.jobs.forConversation(space, rootOf(space, conversationId))?.id ?? null; }

  /** The computer of a folder, when the folder can be used now. */
  #reach(space: UserSpace, held: HeldStored, call: HolderCall, forPerson: boolean): LinkedDevice {
    const device = devicesOf(this.#s).owned(space.id, held.deviceId);
    const { name, state } = this.where(space, held);
    if (!device || state === "gone") throw new UserError("unavailable", heldWords.gone);
    if (state === "away") throw awayError(name, call, forPerson);
    if (state === "paused") throw new UserError("unavailable", heldWords.paused(name));
    return device;
  }
  /** The only way to a computer's folder. Whose it is, whether it can be reached and what the conversation may do is looked at anew for each call. */
  async call<Call extends HolderCall>(space: UserSpace, workspaceId: string, call: Call, { conversationId, signal, onOutput, onAnswer, byPerson = false }: HeldAbout): Promise<HolderResult<Call["do"]>> {
    const held = this.of(space, workspaceId);
    if (!held) throw new UserError("unavailable", heldWords.gone);
    if (conversationId === null && !looks.has(call.do)) throw new UserError("refused", heldWords.there(this.where(space, held).name));
    const mode = conversationId === null ? "plan" as const : space.conversation(conversationId).mode;
    if (mode === "plan" && (changes.has(call.do) || commands.has(call.do))) throw new UserError("refused", heldWords.planned);
    const device = this.#reach(space, held, call, conversationId === null);
    // What a helper does belongs to the conversation it works for: that is what is looked through and put back.
    const root = conversationId === null ? null : rootOf(space, conversationId);
    // What runs in the background is asked about and stopped also after the work itself was.
    const stop = signal ?? (conversationId === null || call.do === "stop" || call.do === "background" ? undefined : this.#s.engine.signalOf(conversationId));
    const about = { mode, conversationId: root, jobId: root === null ? null : this.#jobOf(space, root) };
    const questions = conversationId === null || root === null ? undefined : this.questions.during(space, { conversationId, root, workspaceId, device, byPerson });
    const ended = questions ? AbortSignal.any([questions.signal, ...(stop ? [stop] : [])]) : stop;
    try {
      if (root !== null && (looks.has(call.do) || changes.has(call.do) || commands.has(call.do))) await within(this.#turn(space, workspaceId, held, device, root, about), ended);
      return await device.call(held.folderId, space.id, call, { ...about, ...(ended ? { signal: ended } : {}), ...(questions ? { onQuestion: questions.onQuestion } : {}), ...(onOutput ? { onOutput } : {}), ...(onAnswer ? { onAnswer: (...given) => onAnswer(device, ...given) } : {}) });
    } catch (error) {
      if (stop?.aborted) throw new UserError("conflict", "Stopped.");
      if (questions?.signal.aborted) throw questions.signal.reason;
      throw inWords(error, device, call, conversationId === null);
    } finally { await questions?.end(); }
  }
  /** Tells the computer of a new turn before the first call of it, so that it can go back to how the files were. Calls beside each other wait for the same. */
  async #turn(space: UserSpace, workspaceId: string, held: HeldStored, device: LinkedDevice, root: string, about: { mode: StoredConversation["mode"]; conversationId: string | null; jobId: string | null }): Promise<void> {
    const eventId = space.storeFor(root).path(root).findLast((event) => event.kind === "user")?.id;
    if (eventId === undefined) return;
    const key = `${workspaceId} ${root}`;
    const known = this.#turns.get(key);
    if (known?.eventId === eventId) return known.told;
    const entry = { eventId, told: Promise.resolve() };
    this.#turns.delete(key);
    this.#turns.set(key, entry);
    entry.told = (async () => {
      try {
        const { place, move } = await device.call(held.folderId, space.id, { do: "turn", eventId }, about);
        const now = this.of(space, workspaceId);
        if (now && (now.place !== place || now.move !== move)) this.#s.workspaceManager.putHeld(space, workspaceId, { name: this.#s.workspaceManager.name(space, workspaceId), trusted: this.#s.workspaceManager.trusted(space, workspaceId), held: { ...now, place, move } });
      } catch (error) {
        // An app that cannot keep how the files were says so with `undo`, and the work goes on.
        if (error instanceof HolderError && error.problem === "unknown") return;
        if (this.#turns.get(key) === entry) this.#turns.delete(key);
        throw error;
      }
    })();
    for (const oldest of this.#turns.keys()) if (this.#turns.size > mostTurns) this.#turns.delete(oldest); else break;
    return entry.told;
  }
  forget(conversationId: string): void { this.questions.forget(conversationId); for (const key of this.#turns.keys()) if (key.endsWith(` ${conversationId}`)) this.#turns.delete(key); }

  /** The folder for a conversation; `own` serves what stays on the server. Undefined when its workspace is no such folder. */
  forConversation(space: UserSpace, conversation: StoredConversation, own: Workspace): Workspace | undefined {
    const { id, kind, workspaceId } = conversation;
    return kind === "agent" && workspaceId !== null && this.of(space, workspaceId) ? new HeldWorkspace({ own, helper: conversation, call: (call, about) => this.call(space, workspaceId, call, { conversationId: id, ...about }) }) : undefined;
  }
  /** The folder for a person who looks at files. Nothing can be changed or run through it. */
  forPerson(space: UserSpace, workspaceId: string): Workspace {
    return new HeldWorkspace({
      own: undefined, helper: { helper: null }, call: (call, about) => this.call(space, workspaceId, call, { conversationId: null, ...about }), commands: () => this.status(space, { kind: "agent", workspaceId }), name: () => { const held = this.of(space, workspaceId); return held ? this.where(space, held).name : ""; },
    });
  }

  status(space: UserSpace | null, of: CommandsOf): CommandStatus | undefined {
    const held = space && of?.kind === "agent" && of.workspaceId !== null ? this.of(space, of.workspaceId) : undefined;
    if (!space || !held) return undefined;
    const { name, state } = this.where(space, held);
    const device = { id: held.deviceId, name, online: state === "online" || state === "paused" };
    return state === "gone" ? { engine: "none", reason: heldWords.gone, background: false, network: false, device } : { ...held.commands, device };
  }
  source(): EngineSource {
    return {
      status: (space, of) => this.status(space, of),
      open: (place) => {
        const space = this.#s.spaces.get(place.userId), { workspaceId } = place;
        if (workspaceId === null || !this.of(space, workspaceId)) throw new UserError("unavailable", heldWords.gone);
        return new HeldEngine(this.#s, this, space, { ...place, workspaceId });
      },
    };
  }

  /** What a conversation and its helpers changed, as the computer has it. Paths and sizes are looked at like those of a stranger. */
  async changes(space: UserSpace, conversationId: string): Promise<{ undo: boolean; changes: FileChange[] }> {
    const { id, held } = this.#need(space, conversationId);
    const found = await this.#forPerson(space, id, { do: "changes" }, conversationId);
    return { undo: held.undo, changes: found.slice(0, mostChanges).flatMap((change) => { const path = plainPath(change.path); return path === undefined ? [] : [{ ...change, path }]; }) };
  }
  async revert(space: UserSpace, conversationId: string, path: string): Promise<void> {
    const { id } = this.#need(space, conversationId);
    const inner = plainPath(path);
    if (inner === undefined) throw new UserError("not-found", "That file has not changed.");
    await this.#forPerson(space, id, { do: "revert", path: `/workspace/${inner}` }, conversationId);
  }
  async rewind(space: UserSpace, conversationId: string, eventId: string): Promise<void> {
    const { id } = this.#need(space, conversationId);
    await this.#forPerson(space, id, { do: "rewind", eventId }, conversationId);
  }
  #need(space: UserSpace, conversationId: string): { id: string; held: HeldStored } {
    const work = this.#work(space, space.conversation(conversationId));
    if (!work) throw new UserError("unavailable", heldWords.gone);
    return work;
  }
  /** Asked by a person in the web page, for a conversation of theirs. */
  async #forPerson<Call extends HolderCall>(space: UserSpace, workspaceId: string, call: Call, conversationId: string): Promise<HolderResult<Call["do"]>> {
    const held = this.of(space, workspaceId);
    if (held) this.#reach(space, held, call, true);
    try { return await this.call(space, workspaceId, call, { conversationId, byPerson: true }); } catch (error) {
      throw error instanceof FileError ? new UserError("conflict", error.message) : error;
    }
  }
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, HeldFolders>();
export function provideHeld(services: Services): HeldFolders {
  const held = new HeldFolders(services);
  known.set(services.spaces, held);
  return held;
}
/** Undefined on a server that was built without such folders. */
export const heldOf = ({ spaces }: Pick<Services, "spaces">): HeldFolders | undefined => known.get(spaces);

/** Whether a path lies in a folder whose computer asks by itself. */
export const isThere = (workspace: Workspace, path: string): boolean => workspace.asksItself === true && (path === workspace.folder || path.startsWith(`${workspace.folder}/`));
/** Before a tool needs the folder at `path`: a job waits until its computer is there. */
export async function holderReady(spaces: UserSpaces, { userId, conversation, ask, signal }: Pick<ToolContext, "userId" | "conversation" | "ask" | "signal">, workspace: Workspace, path: string, doing: string): Promise<void> {
  if (isThere(workspace, path)) await heldOf({ spaces })?.connected(spaces.get(userId), conversation.id, doing, ask, signal);
}
