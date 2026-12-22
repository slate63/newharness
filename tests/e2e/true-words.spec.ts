import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestServer } from "../fixtures/server.ts";
import { expect, send, test } from "./helpers.ts";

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
  await expect(question).toContainText("Until you trust it, its AGENTS.md is not read.");
  await expect(question).not.toContainText("MCP");
  await question.getByRole("button", { name: "Trust this workspace" }).click();
  await expect(page.getByTitle("Its instruction files are read when work starts here.")).toHaveText("Trusted");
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

test("the list of changes says when this server cannot make one", async ({ admin: page, server }) => {
  const cannot = page.getByText("This server cannot take snapshots, so changes are not listed here.");
  const nothing = page.getByText("Nothing has changed");
  sandboxIs(server, false);
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await page.reload();
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const changes = page.getByRole("button", { name: /^Changes:/ });
  await changes.click();
  await expect(cannot).toBeVisible();
  await expect(nothing).toHaveCount(0);
  sandboxIs(server, true);
  await page.reload();
  await expect(cannot.or(nothing).or(changes).first()).toBeVisible();
  if ((await changes.getAttribute("aria-expanded")) !== "true") await changes.click();
  await expect(nothing).toBeVisible();
  await expect(cannot).toHaveCount(0);
});

test("the help for notifications promises only what is sent", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAccessibleDescription("Tells you when something needs your decision or a job has ended while you are looking elsewhere.");
});
