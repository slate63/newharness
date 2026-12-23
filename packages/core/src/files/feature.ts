import type { FeatureModule } from "../feature.ts";
import { fileHandlers } from "./keep.ts";
import { changeRecorded, overviewHandlers } from "./overview.ts";

export const filesFeature: FeatureModule = {
  name: "files",
  create: (services) => {
    const { made } = services.spaces;
    made.connect(services);
    return { handlers: { ...fileHandlers, ...overviewHandlers }, hooks: { recorded: (space, id, event) => { made.recorded(space, id, event); changeRecorded(space, id, event); } } };
  },
};
