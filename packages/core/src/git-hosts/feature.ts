import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import { provideGitHosts } from "./index.ts";
import { SavedHosts } from "./saved.ts";

const handlersOf = (saved: SavedHosts): Handlers => ({
  "gitHosts.list": { run: (_p, { space }) => saved.list(space) },
  "gitHosts.save": {
    sensitive: true,
    run: async (input, { user, space }, s) => {
      const host = await saved.save(space, input);
      s.accounts.audit(user.username, input.id ? "changed a git host" : "saved a git host", host.address);
      return host;
    },
  },
  "gitHosts.remove": { sensitive: true, run: ({ id }, { user, space }, s) => { s.accounts.audit(user.username, "removed a git host", saved.remove(space, id).address); return {}; } },
  "gitHosts.test": { run: ({ id }, { space }) => saved.test(space, id) },
});

export const gitHostsFeature: FeatureModule = {
  name: "git-hosts",
  create: (services) => {
    const hosts = provideGitHosts(services), { requests } = hosts, saved = new SavedHosts(services, hosts);
    hosts.signIns = (space) => saved.signIns(space);
    hosts.accountFor = (space, repository) => saved.accountFor(space, repository);
    requests.refused = (space, signIn) => saved.refused(space, signIn);
    const { workspaceManager } = services, ofWorkspace = workspaceManager.credentialFor;
    // A sign-in that was entered for one workspace comes first.
    workspaceManager.credentialFor = (space, id, address) => ofWorkspace(space, id, address) ?? saved.credentialFor(space, address);
    return {
      handlers: handlersOf(saved),
      hosts: (["git", "plugin"] as const).map((purpose) => ({ purpose, list: () => requests.hosts(purpose) })),
      remove: (userId) => requests.forget(userId),
      close: () => requests.close(),
    };
  },
};
