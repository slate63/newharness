import { FakeGitHost } from "../../../fixtures/git-host.ts";
import type { IsolationArea } from "./index.ts";

const commit = "d".repeat(40);
/** Skills in the repositories of others. */
export const area: IsolationArea = {
  own: async (ada, made) => {
    const host = await new FakeGitHost("github").listen();
    host.repository("zanzibar/skills", { refs: { "heads/main": commit }, files: { [commit]: { "SKILL.md": "---\nname: isle\ndescription: zanzibar\n---\nx" } } });
    try {
      const { allowedPrivate } = await ada.call("server.settings", {});
      await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(host.address).host, new URL(host.storage).host] });
      const { address, repository, ref, folder } = await ada.call("skillSources.open", { address: `${host.address}/zanzibar/skills` });
      made.skillSource = (await ada.call("skillSources.save", { address, repository, ref, folder, commit })).id;
    } finally { host.close(); }
  },
  attacks: ({ skillSource, skill }) => ({ "skillSources.delete": { id: skillSource }, "skillSources.stage": { from: "installed", skillId: skill, newest: true } }),
  ownOnly: ["skillSources.picked", "skillSources.list", "skillSources.save", "skillSources.open", "skillSources.close", "skillSources.newer"],
};
