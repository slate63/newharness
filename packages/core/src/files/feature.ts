import type { FeatureModule } from "../feature.ts";

export const filesFeature: FeatureModule = {
  name: "files",
  create: (services) => {
    const { made } = services.spaces;
    made.connect(services);
    return { hooks: { recorded: (space, id, event) => made.recorded(space, id, event) } };
  },
};
