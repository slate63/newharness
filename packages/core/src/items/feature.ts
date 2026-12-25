import { holdsOutsideText } from "../conversation/outside-text.ts";
import { holdsWebText, markWebText } from "../conversation/web-text.ts";
import type { FeatureModule } from "../feature.ts";
import type { UserSpace } from "../users/space.ts";
import { itemHandlers } from "./handlers.ts";
import { ItemTexts } from "./index-texts.ts";
import { tellNews } from "./news.ts";

/** The pages of which the model was shown what the person entered in them, on whichever branch. */
const pagesRead = (space: UserSpace, conversationId: string): string[] => [...new Set(space.storeFor(conversationId).events(conversationId).flatMap((event) => {
  if (event.kind !== "tool" || event.body.name !== "panel") return [];
  const { entered, title } = (event.body.detail ?? {}) as { entered?: boolean; title?: string };
  return entered === true ? [title ?? ""] : [];
}))];

export const itemsFeature: FeatureModule = {
  name: "items",
  create: (services) => {
    const { panel, disk, bus } = services;
    panel.holdsOutside = (space, id) => holdsOutsideText(services, space, id);
    panel.holdsWeb = holdsWebText;
    panel.markWeb = (space, id) => markWebText(services, space, id);
    panel.ensureRoom = (userId, bytes, freshMs) => disk.ensureRoom(userId, bytes, freshMs);
    const texts = new ItemTexts(services);
    panel.onChange.push((space, conversationId, id) => texts.changed(space, conversationId, id));
    panel.onMoved.push((space, id, _from, to) => bus.toUser(space.id, { type: "panel.changed", item: panel.get(space, to, id) }));
    return {
      handlers: itemHandlers, upkeep: () => texts.catchUp(), remove: (userId) => texts.remove(userId), close: () => texts.close(),
      hooks: { atTurn: async (space, { id }, _own, append) => tellNews(services, space, id, append) },
      privateText: (space, id) => [...panel.copied(space, id).map(({ title }) => `copied item ${title}`), ...pagesRead(space, id).map((title) => `entries of page ${title}`)],
    };
  },
};
