import { rmSync } from "node:fs";
import type { FeatureModule } from "../feature.ts";
import { oldStore } from "../server/checkpoints.ts";
import type { UserSpace } from "../users/space.ts";
import { snapshotsOf } from "./service.ts";

/** What was stored within the last hour is never cleaned away, so it is looked at once more when that hour is over. */
const laterMs = 61 * 60_000;

export const snapshotsFeature: FeatureModule = {
  name: "snapshots",
  create: ({ spaces, accounts, config, workspaceManager }) => {
    const snapshots = snapshotsOf({ spaces });
    const waiting = new Set<NodeJS.Timeout>();
    const failed = (error: unknown) => config.log(`Cleaning snapshots: ${error instanceof Error ? error.message : String(error)}`);
    const clean = async (ids: string[]) => { for (const id of ids) try { await snapshots.clean(spaces.get(id)); } catch (error) { failed(error); } };
    const everyone = () => accounts.users().map(({ id }) => id);
    const cleanLater = (ids: () => string[]) => {
      const timer = setTimeout(() => { waiting.delete(timer); void clean(ids().filter((id) => accounts.user(id))); }, laterMs).unref();
      waiting.add(timer);
    };
    /** Everything that names the states of a workspace that is being deleted. Their contents go with the cleaning. */
    const forget = (space: UserSpace, workspaceId: string) => {
      const stores = new Set([snapshots.of(space)]);
      for (const { id } of [...space.conversations.all(), ...space.incognitoConversations()].filter((conversation) => conversation.workspaceId === workspaceId)) {
        space.storeFor(id).db.run("DELETE FROM checkpoints WHERE conversation_id = ?", id);
        rmSync(oldStore(space, id), { recursive: true, force: true });
        stores.add(snapshots.of(space, id));
      }
      space.db.run("DELETE FROM snapshot_pins WHERE workspace_id = ?", workspaceId);
      return Promise.all([...stores].map((store) => store.of(workspaceId, workspaceManager.folder(space, workspaceId)).forget()));
    };
    workspaceManager.onDelete(async (space, id) => {
      // An offered folder has no states, and it can be away. A folder on a computer keeps its own there.
      if (["offered", "held"].includes(workspaceManager.kind(space, id))) return;
      // Cleaning can read much, and nobody waits for it.
      void forget(space, id).then(() => clean([space.id])).catch(failed);
      cleanLater(() => [space.id]);
    });
    return {
      // What a workspace left that was deleted just before the server stopped.
      start: () => cleanLater(everyone),
      upkeep: () => clean(everyone()),
      close: () => { for (const timer of waiting) clearTimeout(timer); },
    };
  },
};
