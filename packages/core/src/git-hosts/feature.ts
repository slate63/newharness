import type { FeatureModule } from "../feature.ts";
import { provideGitHosts } from "./index.ts";

export const gitHostsFeature: FeatureModule = {
  name: "git-hosts",
  create: (services) => {
    const { requests } = provideGitHosts(services);
    return {
      hosts: (["git", "plugin"] as const).map((purpose) => ({ purpose, list: () => requests.hosts(purpose) })),
      remove: (userId) => requests.forget(userId),
      close: () => requests.close(),
    };
  },
};
