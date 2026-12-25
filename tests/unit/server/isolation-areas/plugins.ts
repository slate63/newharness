import { strToU8, zipSync } from "../../../../packages/core/node_modules/fflate/esm/browser.js";
import type { TestClient } from "../../../fixtures/client.ts";
import type { IsolationArea } from "./index.ts";

const show = async (client: TestClient, name: string): Promise<string> => {
  const archive = Buffer.from(zipSync({ [`skills/${name}/SKILL.md`]: strToU8(`---\nname: ${name}\ndescription: zanzibar\n---\nx`), ".claude-plugin/plugin.json": strToU8(JSON.stringify({ name })) }));
  const { status, body } = await client.http("POST", `/api/plugin?name=${name}.zip`, archive);
  if (status !== 200) throw new Error(`The plugin was not taken: ${body}`);
  return (JSON.parse(body) as { stagingId: string }).stagingId;
};

export const area: IsolationArea = {
  own: async (ada, made, server) => {
    made.plugin = (await ada.confirmed("plugins.install", { stagingId: await show(ada, "zan-plugin"), forAll: false })).id;
    made.stagedPlugin = await show(ada, "zan-other");
    made.catalogue = "zanzibar-list";
    server.core.services.spaces.get(made.user).db.run("INSERT INTO catalogues (id, version, hash, updated_at, url, body) VALUES (?, 1, '', ?, 'https://zanzibar.example/a/b', ?)", made.catalogue, new Date().toISOString(), JSON.stringify({ title: "zanzibar", readAt: new Date().toISOString(), problem: "", entries: [] }));
  },
  attacks: ({ plugin, stagedPlugin, catalogue }) => ({
    "plugins.part": { id: plugin, part: "skill:zan-plugin" }, "plugins.install": { stagingId: stagedPlugin, forAll: false }, "plugins.update": { id: plugin, enabled: false },
    "plugins.look": { id: plugin }, "plugins.goBack": { id: plugin }, "plugins.remove": { id: plugin }, "catalogues.read": { id: catalogue }, "catalogues.delete": { id: catalogue },
  }),
  ownOnly: ["plugins.list", "plugins.stage", "plugins.discard", "catalogues.list", "catalogues.save"],
};
