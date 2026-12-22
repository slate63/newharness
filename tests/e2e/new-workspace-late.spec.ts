import type { Page } from "@playwright/test";
import { expect, test } from "./helpers.ts";

const workspace = (page: Page) => page.getByRole("group", { name: "Where this session belongs and works" }).getByRole("button", { name: /^Workspace:/ });

test("the workspace an address names is chosen as soon as the list knows it, unless another was chosen", async ({ admin: page, server }) => {
  const { accounts, spaces, workspaceManager: manager } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  await manager.createScratch(space, "First");
  await manager.createScratch(space, "Second");
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(workspace(page)).toBeVisible();

  // The page is told of the new ones only later.
  const { bus } = server.core.services;
  const toUser = bus.toUser.bind(bus);
  bus.toUser = (id, event) => { if (event.type !== "workspaces.changed") toUser(id, event); };
  const late = await manager.createScratch(space, "Late");
  const later = await manager.createScratch(space, "Later");
  await page.goto(`http://localhost:${server.port}/#/agent/${late.id}`);
  await expect(workspace(page)).toHaveAccessibleName(/First|Second/);
  toUser(space.id, { type: "workspaces.changed" });
  await expect(workspace(page)).toHaveAccessibleName("Workspace: Late");

  await page.goto(`http://localhost:${server.port}/#/agent/${later.id}`);
  await expect(workspace(page)).toHaveAccessibleName("Workspace: Later");
  const last = await manager.createScratch(space, "Last");
  await page.goto(`http://localhost:${server.port}/#/agent/${last.id}`);
  await workspace(page).click();
  await page.getByRole("menuitemradio", { name: "First" }).click();
  toUser(space.id, { type: "workspaces.changed" });
  await workspace(page).click();
  await expect(page.getByRole("menuitemradio", { name: "Last" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(workspace(page)).toHaveAccessibleName("Workspace: First");
});
