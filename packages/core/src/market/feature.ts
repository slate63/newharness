import type { FeatureModule } from "../feature.ts";
import { pickedServers } from "./picked.ts";
import { Registry, registryAddress } from "./registry.ts";

/** MCP servers of others to find and add: the list that ships with the app, and the registry that an administrator may enter. Adding one stays with `connectors.save`. */
export const marketFeature: FeatureModule = {
  name: "market",
  create: (services) => {
    const registry = new Registry(services);
    return {
      handlers: {
        "market.picked": { run: () => [...pickedServers] },
        "market.registry": { run: (_p, _caller, s) => ({ address: registryAddress(s) }) },
        "market.saveRegistry": {
          administrator: true, sensitive: true,
          run: async ({ address, allowPrivate = false }, { user }, s) => { const saved = await registry.save(user.username, address, allowPrivate); s.bus.toEveryone({ type: "market.changed" }); return saved; },
        },
        "market.search": { run: ({ query, cursor }, { user }) => registry.search(user.id, query, cursor) },
      },
      hosts: [{ purpose: "registry", list: () => registry.hosts() }],
      remove: (userId) => registry.remove(userId),
    };
  },
};
