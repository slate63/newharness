import { FakeGitHost } from "../../../fixtures/git-host.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made, server) => {
    const host = await new FakeGitHost("github").listen();
    Object.assign(host, { tokens: ["zanzibar-token"], account: { login: "zanzibar" } });
    try {
      const { allowedPrivate } = await ada.call("server.settings", {});
      await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(host.address).host] });
      made.gitHost = (await ada.confirmed("gitHosts.save", { address: host.address, token: "zanzibar-token" })).id;
    } finally { host.close(); }
    const { spaces } = server.core.services, at = new Date().toISOString();
    made.pull = "zanzibar-pull";
    spaces.get(made.user).db.run("INSERT INTO pulls (id, version, hash, updated_at, workspace_id, host_id, number, body) VALUES (?, 1, '', ?, ?, ?, 7, ?)", made.pull, at, made.workspace, made.gitHost, JSON.stringify({
      number: 7, address: "https://git.example/zanzibar/pulls/7", title: "Zanzibar", body: "", author: "zanzibar", state: "open", draft: false, base: "main", head: "zanzibar", headCommit: "a".repeat(40), fromFork: false,
      mergeable: "yes", why: "", checks: [], checksPartial: false, threads: [], remarksCut: false, conversationId: null, watching: false, fixing: null, checkedAt: at, askedAt: at, known: null,
    }));
  },
  attacks: ({ gitHost, workspace, pull: id }) => ({
    "gitHosts.save": { id: gitHost, address: "https://git.example", token: "mine" }, "gitHosts.remove": { id: gitHost }, "gitHosts.test": { id: gitHost },
    "workspaces.gitFiles": { id: workspace }, "workspaces.suggestCommit": { id: workspace, paths: null }, "workspaces.commit": { id: workspace, message: "mine", paths: null, name: "Bob", email: "bob@example.org" },
    "pulls.list": { workspaceId: workspace }, "pulls.get": { id }, "pulls.refresh": { id }, "pulls.changes": { id }, "pulls.log": { id, checkId: "job:1" }, "pulls.checkout": { id },
    "pulls.open": { workspaceId: workspace, base: "main", head: "mine", title: "Mine", body: "", draft: false }, "pulls.push": { id, message: "mine", paths: null }, "pulls.reply": { id, threadId: null, text: "mine" },
    "pulls.watch": { id, on: true }, "pulls.fix": { id, checkIds: ["job:1"], commentIds: [] }, "pulls.merge": { id, headCommit: "a".repeat(40), method: "merge" },
  }),
  ownOnly: ["gitHosts.list"],
};
