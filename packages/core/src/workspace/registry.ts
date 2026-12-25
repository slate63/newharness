import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FileAct } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import { writableFiles } from "../helpers/kinds.ts";
import { rootOf } from "../online/root.ts";
import type { UserSpace } from "../users/space.ts";
import { LocalWorkspace } from "./local.ts";
import type { Doors } from "./door.ts";
import type { Engines } from "./engines/engines.ts";
import { runsElsewhere } from "./engines/at-work.ts";
import { runsInSandbox, terminalInSandbox } from "./engines/sandbox.ts";
import type { GitAuthor } from "./git/git-work.ts";
import { noGuard, type ProtectedGuard } from "./protected.ts";
import type { Root, Workspace } from "./workspace.ts";

/** What a file tool of the model is about to do. `base` is the hash of what stands at `path`, or null for nothing. A move names its new path in `to`. */
export type FileAction = { path: string; what: FileAct["what"]; base: string | null; to?: string };
/** `why` says for a card what keeps it from being undone. `done` is told once the change stands, with the hash of what the change left. */
export type BeforeChange = { undoable: boolean; why: string; done: (after: string | null) => void };

/** One workspace per conversation: the chat's own scratch folder, or the workspace an agent works in. */
export class Workspaces {
  readonly #open = new Map<string, Workspace>();
  readonly #engines: Pick<Engines, "status" | "open">;
  /** Where an agent conversation's own folder is; set by the workspaces feature. */
  agentFolder: (space: UserSpace, conversation: StoredConversation) => string = () => { throw new Error("Agent workspaces are not available."); };
  /** The folder of an agent conversation where that is not one of the server's own; undefined for all others. Asked at every call, and throws when the person may not use it now. Null: it lies on another computer, so the server has none. */
  agentRoot: (space: UserSpace, conversation: StoredConversation) => Root | null | undefined = () => undefined;
  /** The workspace of a conversation whose folder lies on a computer of the person, asked before all others. `own` serves the roots that stay on the server. */
  held: (space: UserSpace, conversation: StoredConversation, own: LocalWorkspace) => Workspace | undefined = () => undefined;
  /** Waits until a conversation may change files in the folder it works in, where others work too; set by the feature of such folders. */
  takeTurn: (space: UserSpace, conversation: StoredConversation, signal: AbortSignal, say: (text: string) => void) => Promise<void> = async () => {};
  egressSocket: (space: UserSpace, conversation: StoredConversation) => Promise<string | undefined> = async () => undefined;
  /** The hosts its commands can reach now. */
  hosts: (space: UserSpace, conversation: StoredConversation) => string[] = () => [];
  refusedHosts: (conversationId: string) => string[] = () => [];
  /**
   * Keeps what a change by a file tool replaces, and then lets `work` make it; set by the feature for the files of a workspace. Throws the `FileError`
   * ECHANGED when something else stands there by now, and ENOSPC when an old text finds no room. What is kept stays for as long as `work` takes.
   */
  beforeChange: <T>(space: UserSpace, conversation: StoredConversation, action: FileAction, work: (before: BeforeChange) => Promise<T>) => Promise<T> = (_space, _conversation, _action, work) => work({ undoable: false, why: "", done: () => {} });
  /** Told when a command that a conversation runs in the background has ended. */
  backgroundEnded: (space: UserSpace, conversationId: string) => void = () => {};
  /** Told at the same moment, for the previews that such a command is shown in. */
  programEnded: (userId: string) => void = () => {};
  /**
   * The way in to ports that commands of agent work and programs in terminals open. The feature for previews sets it, when programs may be shown at all.
   * Without it no command gets a door.
   */
  doors: Doors | undefined;
  /** Told when a command in the background has opened a port that its door leads to. */
  portOpened: (space: UserSpace, conversationId: string, handle: string, port: number) => void = () => {};

  /** Told when a conversation is done with its workspace. */
  closed: (conversationId: string) => void = () => {};
  /** Folders that this person's commands may read besides their own, such as those of plugins. Asked again at every use. */
  alsoReads: (space: UserSpace) => readonly Root[] = () => [];
  /** Whose name the commits carry that this person's assistant makes with a command. Null: the assistant's own. Set by the feature for commits. */
  authorFor: (space: UserSpace) => GitAuthor | null = () => null;
  /** Remembers which protected files others than its commands put into a workspace from now on; set by the feature `terminals`. */
  guardFor: (space: UserSpace, workspaceId: string) => ProtectedGuard = noGuard;

  constructor(engines: Pick<Engines, "status" | "open">) { this.#engines = engines; }

  for(space: UserSpace, conversation: StoredConversation): Workspace {
    const existing = this.#open.get(conversation.id);
    if (existing) return existing;
    const folder = space.conversationFolder(conversation.id);
    // The helper of a chat reads the files of that chat, and changes none of them.
    const ofChat = conversation.kind === "chat" && conversation.parentId !== null;
    const files = ofChat ? space.conversationFolder(rootOf(space, conversation.id)) : folder;
    const parts = { scratch: join(files, "scratch"), attachments: join(files, "attachments"), spill: join(folder, "spill"), temp: join(folder, "tmp"), skills: join(folder, "skills"),
      // What tools handed over belongs to the conversation a helper works for.
      received: join(space.conversationFolder(rootOf(space, conversation.id)), "received") };
    for (const path of Object.values(parts)) mkdirSync(path, { recursive: true, mode: 0o700 });
    const fixed: Root[] = [
      { inside: "/tmp", host: parts.temp, writable: true },
      { inside: "/attachments", host: parts.attachments, writable: false },
      { inside: "/spill", host: parts.spill, writable: false },
      { inside: "/received", host: parts.received, writable: false },
    ];
    let own: Root | undefined = conversation.kind === "agent" ? undefined : { inside: "/workspace", host: parts.scratch, writable: !ofChat };
    const workspaceRoot = (): Root[] => {
      const root = own ?? this.agentRoot(space, conversation);
      return root === null ? [] : [root ?? (own = { inside: "/workspace", host: this.agentFolder(space, conversation), writable: true })];
    };
    /** Whether a path needs that root. The others stay within reach while it is away. */
    const isElsewhere = (path: string) => /^\/(?!workspace(\/|$))./.test(path);
    const local = new LocalWorkspace({
      files: writableFiles(conversation), spillFolder: parts.spill, refusedHosts: () => this.refusedHosts(conversation.id),
      egressSocket: () => this.egressSocket(space, conversation), hosts: () => this.hosts(space, conversation),
      ended: () => { this.programEnded(space.id); this.backgroundEnded(space, conversation.id); }, doors: () => this.doors, port: (handle, port) => this.portOpened(space, conversation.id, handle, port), author: () => this.authorFor(space),
      guard: () => (conversation.kind === "agent" && conversation.workspaceId ? this.guardFor(space, conversation.workspaceId) : noGuard()),
      takeTurn: (signal, say) => this.takeTurn(space, conversation, signal, say),
      of: { userId: space.id, conversationId: conversation.id, workspaceId: conversation.kind === "agent" ? conversation.workspaceId : null },
      commands: { status: () => this.#engines.status(space, conversation), open: (place) => this.#engines.open(space, conversation, place) },
      roots: (path) => [...(path !== undefined && isElsewhere(path) ? [] : workspaceRoot()), ...fixed, ...this.alsoReads(space), ...(existsSync(parts.skills) ? readdirSync(parts.skills).map((name) => ({ inside: `/skills/${name}`, host: join(parts.skills, name), writable: false })) : [])],
    });
    const workspace = this.held(space, conversation, local) ?? local;
    this.#open.set(conversation.id, workspace);
    return workspace;
  }
  /** The workspace if the conversation has used one, without making it. */
  opened(conversationId: string): Workspace | undefined { return this.#open.get(conversationId); }
  /** Whether a command runs in the sandbox in this workspace now, in any conversation, or a terminal is open there. Either has the protected files mounted. */
  commandRuns(workspaceId: string): boolean { return runsInSandbox(workspaceId) || terminalInSandbox(workspaceId); }
  /** Whether a command works on its files now, here or on another computer. Without terminals, because one that only waits for its person is in nobody's way. */
  commandWorks(workspaceId: string): boolean { return runsInSandbox(workspaceId) || runsElsewhere(workspaceId); }
  skillFolder(space: UserSpace, conversationId: string, name: string): string { return join(space.conversationFolder(conversationId), "skills", name); }
  async close(conversationId: string): Promise<void> {
    const workspace = this.#open.get(conversationId);
    this.#open.delete(conversationId);
    await workspace?.close();
    this.closed(conversationId);
  }
  async closeAll(): Promise<void> { await Promise.all([...this.#open.keys()].map((id) => this.close(id))); }
}
