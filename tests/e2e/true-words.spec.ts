import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

/** Agent work in a workspace of its own that has two files and came from elsewhere. */
async function broughtFiles(server: TestServer) {
  const { accounts, spaces, workspaceManager: manager } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const workspace = await manager.createScratch(space, "Brought along");
  for (const name of ["AGENTS.md", "note.txt"]) writeFileSync(join(manager.folder(space, workspace.id), name), "Be brief.\n");
  // An upload needs the sandbox, which this computer may not have.
  const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", workspace.id) as { body: string };
  space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), kind: "upload", trusted: false }), workspace.id);
  return workspace;
}

test("the question of trust speaks only of the files that are read", async ({ admin: page, server }) => {
  const { id } = await broughtFiles(server);
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  const question = page.getByRole("region", { name: "Do you trust what is in this workspace?" });
  await expect(question).toContainText("Until you trust it, its AGENTS.md and its MCP server file are not read. Trusting it starts no new server.");
  await question.getByRole("button", { name: "Trust this workspace" }).click();
  await expect(page.getByTitle("Its instruction files are read when work starts here. Its MCP servers are offered below.")).toHaveText("Trusted");
});

test("the help for notifications promises only what is sent", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAccessibleDescription("Tells you when a reply is ready or something needs your decision while you are looking elsewhere.");
});
