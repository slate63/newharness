import { UserError } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import { now } from "../storage/ids.ts";
import { Following } from "./follow.ts";
import { shareHandlers, tellShare } from "./handlers.ts";
import { publicRoute } from "./public.ts";
import { openShares, type StoredShare } from "./store.ts";
import { sharedChatsIn } from "./take.ts";

const gone = (error: unknown): boolean => error instanceof UserError && error.code === "not-found";

/** Copies of single items and chats that a person shows to others who have an account here, or to whoever has its address, once the administrator allows it. */
export const sharesFeature: FeatureModule = {
  name: "shares",
  create: (services) => {
    const { panel, spaces, disk, config } = services;
    const store = openShares(services);
    // A copy lies outside its owner's folder and counts as theirs all the same.
    disk.also((userId) => [store.folder(userId)]);

    const peopleOf = (share: StoredShare): string[] => store.people(share).map(({ id }) => id);
    const following = new Following(services, store, (share) => tellShare(services, share, peopleOf(share)));

    const end = (shares: readonly StoredShare[]): void => {
      for (const share of shares) {
        const people = peopleOf(share);
        store.remove(share);
        tellShare(services, share, people);
      }
    };
    /** What is done here follows a change of the person's own things, which must never fail because of a share. */
    const quietly = (what: string, work: () => void): void => {
      try { work(); } catch (error) { config.log(`Shares, ${what}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
    };
    const ofChat = (ownerId: string, conversationId: string): StoredShare[] => store.ofConversation(ownerId, conversationId).filter(({ kind }) => kind === "chat");
    // Whichever way a chat goes: by itself, with its project or with its job. The share of an item that was moved to the library before is no longer one of this chat.
    spaces.onDeleted.push((space, conversationId) => quietly("a deleted chat", () => end(store.ofConversation(space.id, conversationId))));
    panel.onMoved.push((space, id, from, to) => quietly("a moved item", () => { store.moveItem(space.id, id, from, to); }));
    panel.onChange.push((space, conversationId, id) => quietly("a changed item", () => {
      const shares = store.ofItem(space.id, id);
      if (shares.length) {
        try { panel.get(space, conversationId, id); following.changed(shares); } catch (error) { if (!gone(error)) throw error; end(shares); }
      }
      // The copy of a chat holds its items too.
      following.changed(ofChat(space.id, conversationId));
    }));

    /** Ended shares go with their folder. So do those whose source is gone, and folders without a share, in case the server stopped between the two steps of a removal. */
    const upkeep = (): void => {
      const at = now();
      for (const share of store.all()) {
        let over = share.endsAt !== null && share.endsAt <= at;
        if (!over) {
          try {
            const space = spaces.get(share.ownerId);
            if (!space.conversations.has(share.conversationId)) over = true;
            else if (share.itemId !== null) panel.get(space, share.conversationId, share.itemId);
          } catch (error) { if (!gone(error)) throw error; over = true; }
        }
        if (over) end([share]);
        // A change just before the server stopped may not be in the copy yet.
        else following.changed([share]);
      }
      store.removeStray();
    };

    return {
      handlers: shareHandlers, routes: [publicRoute(services, store)], upkeep, close: () => following.close(),
      hooks: { settled: (space, conversation) => quietly("the end of a reply", () => following.changed(ofChat(space.id, conversation.id))) },
      // Also on a branch that leaves before the notice: the messages there are still those of somebody else.
      outsideText: (space, id) => sharedChatsIn(space, id).length > 0,
      privateText: (space, id) => sharedChatsIn(space, id).map((title) => `shared chat ${title}`),
      remove: (userId) => {
        const had = store.count(userId) > 0;
        store.removeOwner(userId);
        if (had) services.bus.toEveryone({ type: "shares.changed" });
      },
    };
  },
};
