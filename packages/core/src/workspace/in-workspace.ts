import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { enginesOf } from "./engines/engines.ts";
import { LocalWorkspace } from "./local.ts";
import type { Workspace } from "./workspace.ts";

/** A workspace without a conversation, with a `/tmp` of its own that is gone afterwards. */
export async function inWorkspace<T>(s: Services, space: UserSpace, workspaceId: string, work: (workspace: Workspace) => Promise<T>): Promise<T> {
  // Fails for one that is not this person's.
  s.workspaceManager.name(space, workspaceId);
  if (!s.workspaceManager.trusted(space, workspaceId)) throw new UserError("refused", "Choose a workspace you trust to try this in.");
  mkdirSync(join(space.folder, "tmp"), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(space.folder, "tmp", "hook-"));
  const workspace = new LocalWorkspace({
    of: { userId: space.id, conversationId: null, workspaceId }, spillFolder: join(temporary, "spill"),
    roots: () => [s.workspaceManager.rootFor(space, workspaceId), { inside: "/tmp", host: temporary, writable: true }, ...s.workspaces.alsoReads(space)],
    commands: { status: () => enginesOf(s).status(space, { kind: "agent", workspaceId }), open: (place) => enginesOf(s).open(space, null, place) },
  });
  try { return await work(workspace); } finally { await workspace.close(); rmSync(temporary, { recursive: true, force: true }); }
}
