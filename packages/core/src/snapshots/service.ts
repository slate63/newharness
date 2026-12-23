import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Services } from "../server/services.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { checkHash } from "./objects.ts";
import { Snapshots } from "./snapshots.ts";

/** What features do with the contents they keep, for the person whose `space` they give. */
export type SnapshotService = {
  /** With an incognito conversation its own store, otherwise the person's. */
  of(space: UserSpace, conversationId?: string): Snapshots;
  /** A snapshot or a single content that must stay for this workspace. `why` is the feature's own word, such as `copy:<id>`. One row for each `why` and hash. */
  pin(space: UserSpace, workspaceId: string, why: string, hash: string): void;
  unpin(space: UserSpace, workspaceId: string, why: string): void;
  pinned(space: UserSpace, workspaceId: string, why: string): string[];
  /** For features with rows of their own: asked at every cleaning. A list that fails stops the cleaning, so nothing is lost. */
  keeps(name: string, list: (space: UserSpace) => string[]): void;
  /** Cleans the person's store and those of their open incognito conversations. */
  clean(space: UserSpace): Promise<{ freed: number }>;
};

function createService(): SnapshotService {
  /** By what owns the store, so that it is forgotten with its owner: the person's space, or the tables of an incognito conversation. */
  const stores = new WeakMap<object, Snapshots>();
  const lists = new Map<string, (space: UserSpace) => string[]>();
  const storeAt = (owner: object, folder: string): Snapshots => {
    let store = stores.get(owner);
    if (!store) stores.set(owner, (store = new Snapshots(join(folder, "snapshots"))));
    return store;
  };
  /** What the messages in these tables go back to. Snapshots of the older kind, with 40 digits, lie elsewhere. */
  const named = ({ db }: Pick<UserSpace, "db">): string[] => db.all("SELECT DISTINCT snapshot FROM checkpoints").map((row) => String(row.snapshot)).filter((hash) => !/^[0-9a-f]{40}$/.test(hash));
  const keptFor = (space: UserSpace): string[] => [...space.db.all("SELECT DISTINCT snapshot FROM snapshot_pins").map((row) => String(row.snapshot)), ...[...lists.values()].flatMap((list) => [...list(space)])];

  const service: SnapshotService = {
    of(space, conversationId) {
      // Fails for a conversation that is not this person's, or is closed.
      if (conversationId === undefined || !space.conversation(conversationId).incognito) return storeAt(space, space.folder);
      const folder = space.conversationFolder(conversationId);
      // Made only here, while the conversation is open. The store makes nothing above itself, so it cannot bring the folder back later.
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      return storeAt(space.storeFor(conversationId), folder);
    },
    pin(space, workspaceId, why, hash) {
      space.db.run("INSERT INTO snapshot_pins (snapshot, workspace_id, why, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", checkHash(hash), workspaceId, why, new Date().toISOString());
    },
    unpin(space, workspaceId, why) { space.db.run("DELETE FROM snapshot_pins WHERE workspace_id = ? AND why = ?", workspaceId, why); },
    pinned: (space, workspaceId, why) => space.db.all("SELECT snapshot FROM snapshot_pins WHERE workspace_id = ? AND why = ? ORDER BY at, snapshot", workspaceId, why).map((row) => String(row.snapshot)),
    keeps(name, list) {
      // A second list would silently take the place of the first, and what that one names would go.
      if (lists.has(name)) throw new Error(`There is a list of kept contents named ${name} already.`);
      lists.set(name, list);
    },
    async clean(space) {
      let { freed } = await service.of(space).clean(() => new Set([...named(space), ...keptFor(space)]));
      for (const { id } of space.incognitoConversations()) {
        if (!space.has(id)) continue;
        try {
          // What the person's own rows name is kept here too: a feature may have stored it for this conversation.
          freed += (await service.of(space, id).clean(() => new Set([...named(space.storeFor(id)), ...keptFor(space)]))).freed;
        } catch (error) { if (space.has(id)) throw error; /* It was closed meanwhile, and its store went with it. */ }
      }
      return { freed };
    },
  };
  return service;
}

const known = new WeakMap<UserSpaces, SnapshotService>();
/** That of this server, found by its `spaces`, because some tools are made before the other services. Several servers can run in one process. */
export function snapshotsOf({ spaces }: Pick<Services, "spaces">): SnapshotService {
  let service = known.get(spaces);
  if (!service) known.set(spaces, (service = createService()));
  return service;
}
