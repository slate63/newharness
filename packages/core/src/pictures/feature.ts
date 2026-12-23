import type { FeatureModule } from "../feature.ts";
import { pictureRoute } from "./route.ts";
import { viewRoute, viewUpload } from "./view-route.ts";

export const picturesFeature: FeatureModule = { name: "pictures", create: (services) => {
  services.spaces.pictures.connect(services);
  return { routes: [pictureRoute(services), viewRoute(services)], uploads: [viewUpload] };
} };
