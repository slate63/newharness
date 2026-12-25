import { FakeGitHost } from "../../../fixtures/git-host.ts";
import type { IsolationArea } from "./index.ts";

const commit = "d".repeat(40);
/** What a person brings in from the repositories of others: for now skills. */
export const area: IsolationArea = {
  own: async (ada, made) => {
    const host = await new FakeGitHost("github").listen();
    host.repository("zanzibar/skills", { refs: { "heads/main": commit }, files: { [commit]: { "SKILL.md": "---\nname: isle\ndescription: zanzibar\n---\nx" } } });
    try {
      const { allowedPrivate } = await ada.call("server.settings", {});
      await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(host.address).host, new URL(host.storage).host] });
      const { address, repository, ref, folder } = await ada.call("catalogues.open", { address: `${host.address}/zanzibar/skills` });
      made.catalogue = (await ada.call("catalogues.save", { address, repository, ref, folder, commit })).id;
    } finally { host.close(); }
  },
  attacks: ({ catalogue, skill }) => ({ "catalogues.delete": { id: catalogue }, "catalogues.stage": { from: "installed", skillId: skill, newest: true } }),
  ownOnly: ["catalogues.picked", "catalogues.list", "catalogues.save", "catalogues.open", "catalogues.close", "catalogues.newer"],
};
