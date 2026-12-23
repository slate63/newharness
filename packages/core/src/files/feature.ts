import type { FeatureModule } from "../feature.ts";
import { fileHandlers } from "./keep.ts";

export const filesFeature: FeatureModule = {
  name: "files",
  create: (services) => {
    const { made } = services.spaces;
    made.connect(services);
    return { handlers: fileHandlers, hooks: { recorded: (space, id, event) => made.recorded(space, id, event) } };
  },
};
