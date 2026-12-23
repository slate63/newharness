import { holdsOutsideText } from "../conversation/outside-text.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import type { FeatureModule } from "../feature.ts";
import { itemHandlers } from "./handlers.ts";

export const itemsFeature: FeatureModule = {
  name: "items",
  create: (services) => {
    const { panel, disk } = services;
    panel.holdsOutside = (space, id) => holdsOutsideText(services, space, id);
    panel.holdsWeb = holdsWebText;
    panel.ensureRoom = (userId, bytes, freshMs) => disk.ensureRoom(userId, bytes, freshMs);
    return { handlers: itemHandlers };
  },
};
