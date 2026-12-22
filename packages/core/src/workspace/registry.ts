import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { StoredConversation } from "../conversation/store.ts";
import { writableFiles } from "../helpers/kinds.ts";
import type { UserSpace } from "../users/space.ts";
import { LocalWorkspace } from "./local.ts";
import type { SandboxStatus } from "./sandbox-status.ts";
import type { Root, Workspace } from "./workspace.ts";

/** One workspace per conversation: the chat's own scratch folder, or the workspace an agent works in. */
export class Workspaces {
  readonly #open = new Map<string, Workspace>();
  readonly #sandbox: () => SandboxStatus;
  /** Where an agent conversation's own folder is; set by the workspaces feature. */
  agentFolder: (space: UserSpace, conversation: StoredConversation) => string = () => { throw new Error("Agent workspaces are not available."); };
  egressSocket: (space: UserSpace, conversation: StoredConversation) => Promise<string | undefined> = async () => undefined;
  refusedHosts: (conversationId: string) => string[] = () => [];

  /** Told when a conversation is done with its workspace. */
  closed: (conversationId: string) => void = () => {};

  constructor(sandbox: () => SandboxStatus) { this.#sandbox = sandbox; }

  for(space: UserSpace, conversation: StoredConversation): Workspace {
    const existing = this.#open.get(conversation.id);
    if (existing) return existing;
    const folder = space.conversationFolder(conversation.id);
    const parts = { scratch: join(folder, "scratch"), attachments: join(folder, "attachments"), spill: join(folder, "spill"), temp: join(folder, "tmp"), skills: join(folder, "skills") };
    for (const path of Object.values(parts)) mkdirSync(path, { recursive: true, mode: 0o700 });
    const fixed: Root[] = [
      { inside: "/tmp", host: parts.temp, writable: true },
      { inside: "/workspace", host: conversation.kind === "agent" ? this.agentFolder(space, conversation) : parts.scratch, writable: true },
      { inside: "/attachments", host: parts.attachments, writable: false },
      { inside: "/spill", host: parts.spill, writable: false },
    ];
    const workspace = new LocalWorkspace({
      files: writableFiles(conversation), spillFolder: parts.spill, sandbox: this.#sandbox(), egressSocket: () => this.egressSocket(space, conversation), refusedHosts: () => this.refusedHosts(conversation.id),
      roots: () => [...fixed, ...(existsSync(parts.skills) ? readdirSync(parts.skills).map((name) => ({ inside: `/skills/${name}`, host: join(parts.skills, name), writable: false })) : [])],
    });
    this.#open.set(conversation.id, workspace);
    return workspace;
  }
  /** The workspace if the conversation has used one, without making it. */
  opened(conversationId: string): Workspace | undefined { return this.#open.get(conversationId); }
  skillFolder(space: UserSpace, conversationId: string, name: string): string { return join(space.conversationFolder(conversationId), "skills", name); }
  async close(conversationId: string): Promise<void> {
    const workspace = this.#open.get(conversationId);
    this.#open.delete(conversationId);
    await workspace?.close();
    this.closed(conversationId);
  }
  async closeAll(): Promise<void> { await Promise.all([...this.#open.keys()].map((id) => this.close(id))); }
}
