import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const reason = "This computer cannot confine programs.";
/** Whether commands can run is a matter of the computer, so the test says it. */
const sandboxIs = (server: TestServer, available: boolean): void => { server.core.services.sandbox = () => (available ? { available } : { available, reason }); };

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

test("downloading everything is offered only where it works, and single files everywhere", async ({ admin: page, server }) => {
  const { id } = await broughtFiles(server);
  sandboxIs(server, false);
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await page.reload();
  const everything = page.getByRole("button", { name: "Download everything" });
  await expect(everything).toHaveAttribute("aria-disabled", "true");
  await expect(everything).toHaveAccessibleDescription(new RegExp(reason));
  await page.getByRole("button", { name: "note.txt" }).click();
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect((await saved).suggestedFilename()).toBe("note.txt");
  sandboxIs(server, true);
  await page.reload();
  await expect(everything).not.toHaveAttribute("aria-disabled");
});

test("the help for notifications promises only what is sent", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAccessibleDescription("Tells you when a reply is ready or something needs your decision while you are looking elsewhere.");
});
