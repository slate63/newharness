import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import { workspaceServers } from "./workspace-servers.ts";

const handlers: Handlers = {
  "workspaces.servers": { run: ({ id }, { space }, s) => workspaceServers(s, space, id) },
};
export const agreementsFeature: FeatureModule = { name: "agreements", create: () => ({ handlers }) };
