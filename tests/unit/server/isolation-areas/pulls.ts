import { FakeGitHost } from "../../../fixtures/git-host.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made) => {
    const host = await new FakeGitHost("github").listen();
    Object.assign(host, { tokens: ["zanzibar-token"], account: { login: "zanzibar" } });
    try {
      const { allowedPrivate } = await ada.call("server.settings", {});
      await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(host.address).host] });
      made.gitHost = (await ada.confirmed("gitHosts.save", { address: host.address, token: "zanzibar-token" })).id;
    } finally { host.close(); }
  },
  attacks: ({ gitHost, workspace }) => ({
    "gitHosts.save": { id: gitHost, address: "https://git.example", token: "mine" }, "gitHosts.remove": { id: gitHost }, "gitHosts.test": { id: gitHost },
    "workspaces.gitFiles": { id: workspace }, "workspaces.suggestCommit": { id: workspace, paths: null }, "workspaces.commit": { id: workspace, message: "mine", paths: null, name: "Bob", email: "bob@example.org" },
  }),
  ownOnly: ["gitHosts.list"],
};
