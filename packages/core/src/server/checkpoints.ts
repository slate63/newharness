import { join } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { Taken } from "../snapshots/snapshots.ts";
import type { UserSpace } from "../users/space.ts";
import { Checkpoints } from "../workspace/checkpoints.ts";
import type { Services } from "./services.ts";

/** The states of the files that one conversation works on. */
export type ConversationSnapshots = {
  /** `also`: files that belong to the state even where the ignore rules leave them out now. Never throws. */
  take(options?: { also?: readonly string[]; signal?: AbortSignal | undefined }): Promise<Taken>;
  changes(snapshot: string): Promise<FileChange[]>;
  /** Gives the files that could not be put back or removed. Nobody may be at work on the files meanwhile. */
  restore(snapshot: string): Promise<string[]>;
  restoreFile(snapshot: string, path: string): Promise<void>;
};

/** After this long a page is told what the work waits for. */
const quietMs = 3000;
/** States from before there was one store for each person. They are read by git in the sandbox, until they are 30 days old. */
export const isOldKind = (snapshot: string): boolean => /^[0-9a-f]{40}$/.test(snapshot);
export const oldKindReason = "that state is of an older kind, which needs the command sandbox, and it does not work here";
export const isUsable = (s: Pick<Services, "sandbox">, snapshot: string): boolean => !isOldKind(snapshot) || s.sandbox().available;
/** Where the older kind lies. */
export const oldStore = (space: UserSpace, conversationId: string): string => join(space.conversationFolder(conversationId), "checkpoints");

/** There are none for a folder on a person's computer, which keeps its own, and none for an offered folder: others work in it too, and putting it back as a whole would undo their work. */
export function checkpointsOf(s: Services, space: UserSpace, conversationId: string): ConversationSnapshots | undefined {
  const { kind, workspaceId } = space.conversation(conversationId);
  if (kind !== "agent" || !workspaceId) return undefined;
  if (!s.workspaceExists(space, workspaceId) || ["offered", "held"].includes(s.workspaceManager.kind(space, workspaceId))) return undefined;
  const folder = s.workspaceManager.folder(space, workspaceId);
  const states = snapshotsOf(s).of(space, conversationId).of(workspaceId, folder);
  const old = (): Checkpoints => {
    if (!s.sandbox().available) throw new UserError("unavailable", `No state was saved then: ${oldKindReason}`);
    return new Checkpoints(folder, oldStore(space, conversationId));
  };
  return {
    async take({ also, signal } = {}) {
      const held: (() => void)[] = [];
      let isTold = false;
      const tell = (on: boolean) => { isTold = on; s.bus.toOpen(space.id, conversationId, { type: "snapshots.saving", conversationId, on }); };
      const timer = setTimeout(tell, quietMs, true);
      try {
        return await states.take({ ...(also && { also }), ...(signal && { signal }), room: async (bytes) => { held.push(await s.disk.ensureRoom(space.id, bytes, 60_000)); } });
      } finally {
        clearTimeout(timer);
        if (isTold) tell(false);
        for (const release of held) release();
      }
    },
    changes: async (snapshot) => (isOldKind(snapshot) ? old() : states).changes(snapshot),
    restore: async (snapshot) => { if (!isOldKind(snapshot)) return (await states.restore(snapshot)).failed; await old().restore(snapshot); return []; },
    restoreFile: async (snapshot, path) => (isOldKind(snapshot) ? old() : states).restoreFile(snapshot, path),
  };
}
