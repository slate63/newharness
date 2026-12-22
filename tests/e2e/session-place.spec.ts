import type { Page } from "@playwright/test";
import { box, expect, send, test } from "./helpers.ts";

const place = (page: Page) => page.getByRole("group", { name: "Where this session belongs and works" });

test("a session is started in a project, on the server, and its folder and branch are chosen", async ({ admin: page, server }) => {
  const { accounts, spaces, workspaceManager: manager, projects } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const shop = await manager.createScratch(space, "Shop code");
  await manager.createScratch(space, "Other");
  // Git runs only in the sandbox, which this computer may not have: these stand in for it.
  let branch = "main";
  const names = ["main", "fix-basket"];
  const describe = manager.describe.bind(manager);
  manager.describe = async (who, id) => ({ ...(await describe(who, id)), git: id === shop.id ? { branch, changed: 0, ahead: 0, behind: 0 } : null });
  manager.branches = async () => ({ current: branch, more: true, branches: [...names.map((name) => ({ name, local: true })), { name: "far-away", local: false }] });
  manager.switchBranch = async (who, id, name, create) => { if (create) names.push(name); branch = name; return manager.describe(who, id); };
  await page.reload();

  // A chat: the project is made on the spot, and the message that was being written stays.
  await box(page).fill("half a thought");
  await place(page).getByRole("button", { name: "Location: Server" }).click();
  await expect(page.getByRole("menuitemradio", { name: /This computer.*desktop app/ })).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: "test-results/place-location.png" });
  await page.keyboard.press("Escape");
  await place(page).getByRole("button", { name: "Project: No project" }).click();
  await page.getByRole("menuitem", { name: "New project" }).click();
  await page.locator("dialog[open]").getByLabel("Name").fill("Web shop");
  await page.keyboard.press("Enter");
  await expect(place(page).getByRole("button", { name: "Project: Web shop" })).toBeVisible();
  await expect(box(page)).toHaveValue("half a thought");
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(page.locator(".screen-head").getByRole("link", { name: "Web shop" })).toBeVisible();

  // The project's own workspace comes with it.
  const project = projects.list(space)[0]?.id as string;
  await page.goto(`http://localhost:${server.port}/#/project/${project}`);
  await page.getByRole("combobox", { name: "Workspace for agent work" }).selectOption({ label: "Shop code" });
  await expect.poll(() => projects.get(space, project).workspaceId).toBe(shop.id);
  await page.screenshot({ path: "test-results/place-project.png", fullPage: true });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await place(page).getByRole("button", { name: "Project: No project" }).click();
  await page.getByRole("menuitemradio", { name: "Web shop" }).click();
  await expect(place(page).getByRole("button", { name: "Workspace: Shop code" })).toBeVisible();

  await place(page).getByRole("button", { name: "Branch: main" }).click();
  const list = page.getByRole("dialog", { name: "Branch" });
  await expect(list.getByRole("button", { name: /far-away/ })).toContainText("On the git host");
  await page.screenshot({ path: "test-results/place-branch.png" });
  await list.getByRole("button", { name: "fix-basket" }).click();
  await place(page).getByRole("button", { name: "Branch: fix-basket" }).click();
  // It may have moved elsewhere meanwhile: the one that was current when it was opened can still be chosen.
  await manager.switchBranch(space, shop.id, "main", false, () => undefined);
  server.core.services.bus.toUser(space.id, { type: "workspaces.changed" });
  await expect(place(page).getByRole("button", { name: "Branch: main" })).toBeVisible();
  await list.getByRole("button", { name: "fix-basket" }).click();
  await place(page).getByRole("button", { name: "Branch: fix-basket" }).click();
  await list.getByLabel("Find or name a branch").fill("an-old-one");
  await list.getByRole("button", { name: /Switch to an-old-one/ }).click();
  await place(page).getByRole("button", { name: "Branch: an-old-one" }).click();
  await list.getByLabel("Find or name a branch").fill("new-till");
  await list.getByRole("button", { name: /Make the branch new-till/ }).click();
  await expect(place(page).getByRole("button", { name: "Branch: new-till" })).toBeVisible();
  for (const [colorScheme, width] of [["dark", 1280], ["light", 375]] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 760 });
    await page.waitForTimeout(300);
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await page.screenshot({ path: `test-results/place-${colorScheme}-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 760 });
  await send(page, "hello");
  await expect(page.locator(".screen-head").getByRole("link", { name: "Shop code (new-till)" })).toBeVisible();

  // One that is deleted elsewhere is no longer chosen.
  const doomed = await manager.createScratch(space, "Doomed");
  await page.goto(`http://localhost:${server.port}/#/agent/${doomed.id}`);
  await expect(place(page).getByRole("button", { name: "Workspace: Doomed" })).toBeVisible();
  await manager.delete(space, doomed.id);
  await expect(place(page).getByRole("button", { name: "Workspace: A new empty workspace" })).toBeVisible();

  // A long list that arrives late still fits on a phone.
  manager.branches = async () => { await new Promise((resolve) => { setTimeout(resolve, 200); }); return { current: branch, more: false, branches: Array.from({ length: 40 }, (_, index) => ({ name: `branch-${index}`, local: true })) }; };
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(`http://localhost:${server.port}/#/agent/${shop.id}`);
  await place(page).getByRole("button", { name: /^Branch:/ }).click();
  await expect(list.getByRole("button", { name: "branch-39" })).toBeAttached();
  await expect(list).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 760 });

  // What was cancelled while it was being made does not take the place of what was chosen after it.
  const gate = Promise.withResolvers<void>();
  const createScratch = manager.createScratch.bind(manager);
  manager.createScratch = async (who, name) => { await gate.promise; return createScratch(who, name); };
  await place(page).getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("menuitem", { name: "Add a repository or files" }).click();
  await page.locator("dialog[open]").getByRole("button", { name: "Empty" }).click();
  await page.locator("dialog[open]").getByLabel("Name").fill("Late");
  await page.locator("dialog[open]").getByRole("button", { name: "Create" }).click();
  await page.locator("dialog[open]").getByRole("button", { name: "Cancel" }).click();
  gate.resolve();
  await expect.poll(async () => (await manager.list(space)).map((each) => each.name)).toContain("Late");
  await page.waitForTimeout(300);
  await expect(place(page).getByRole("button", { name: "Workspace: Shop code" })).toBeVisible();

  // A folder without git says so.
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await place(page).getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("menuitemradio", { name: "Other" }).click();
  await expect(place(page).getByRole("button", { name: "Branch: No branches" })).toHaveAttribute("aria-disabled", "true");
});
