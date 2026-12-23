import type { Page } from "@playwright/test";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const entries = ["Skills", "Helpers", "MCP", "Memory", "Workspaces", "Jobs", "General", "Phone and notifications", "Models", "Permissions", "Git hosts", "Account and sessions", "Privacy", "Storage", "API", "Users", "Server settings", "Address", "Audit log"];
const menu = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const current = (page: Page) => menu(page).locator("[aria-current=page]");
const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });

/** One job with a question and one proposed memory: two things that wait for the person. */
async function leaveTwoWaiting(page: Page, server: TestServer): Promise<void> {
  const { core } = server;
  const space = core.services.spaces.get(core.services.accounts.users()[0]?.id as string);
  server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Noted." } : { calls: [{ name: "note", args: { text: "The user likes rye bread." } }] });
  await send(page, "I like rye bread");
  await expect(page.getByRole("article").getByText("Noted.")).toBeVisible();
  server.model.script = () => ({ calls: [{ name: "ask_user", args: { question: "Which colour?", options: ["Blue", "Red"] } }] });
  const workspace = await core.services.workspaceManager.createScratch(space, "Shed");
  core.services.jobs.create(space, { kind: "agent", prompt: "Paint", title: "Paint the shed", workspaceId: workspace.id, mode: "ask" });
}

test("one entry at the bottom left leads to a menu that holds everything", async ({ admin: page, server }) => {
  const foot = page.getByRole("complementary", { name: "Menu" }).locator(".sidebar-foot");
  await expect(foot.getByRole("link")).toHaveCount(1);
  await expect(foot.getByRole("button")).toHaveCount(0);
  await expect(foot.getByRole("link", { name: "Settings, signed in as ada", exact: true })).toBeVisible();
  await leaveTwoWaiting(page, server);
  const settings = foot.getByRole("link", { name: "Settings, signed in as ada, 2 things are waiting for you" });
  await settings.click();
  await expect(title(page, "General")).toBeVisible();
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(menu(page).getByRole("heading")).toHaveText(["Assistant", "Your settings", "Administration"]);
  await expect(menu(page).locator("a .row-title")).toHaveText(entries);
  await expect(menu(page).getByRole("link", { name: "Jobs 1 waiting" })).toBeVisible();
  await expect(menu(page).getByRole("link", { name: "Memory 1 proposal" })).toBeVisible();
  // No name is cut short, not even beside a badge.
  expect(await menu(page).locator(".row-title").evaluateAll((all) => all.every((each) => each.scrollWidth <= each.clientWidth))).toBe(true);
  for (const name of entries) {
    const link = menu(page).getByRole("link", { name });
    await link.click();
    await expect(title(page, name)).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(current(page)).toHaveText(new RegExp(`^${name}`));
    await expect(link).toBeFocused();
  }
  await page.getByRole("link", { name: "Back to chat" }).click();
  await expect(box(page)).toBeVisible();
  await settings.click();
  await menu(page).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("addresses of details open beside the menu, and a project's skill leads back to its project", async ({ admin: page, server }) => {
  const { core } = server;
  const space = core.services.spaces.get(core.services.accounts.users()[0]?.id as string);
  const workspace = await core.services.workspaceManager.createScratch(space, "Shed");
  await page.goto(`http://localhost:${server.port}/#/workspaces/${workspace.id}`);
  await expect(title(page, "Shed")).toBeVisible();
  await expect(current(page)).toHaveText("Workspaces");
  await page.getByRole("link", { name: "All workspaces" }).click();
  await expect(title(page, "Workspaces")).toBeVisible();

  await page.getByRole("button", { name: /new project/i }).click();
  await page.locator("dialog[open]").getByRole("textbox").fill("Handbook");
  await page.keyboard.press("Enter");
  await expect(title(page, "Handbook")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  const project = page.url().split("/").at(-1) as string;
  await page.goto(`http://localhost:${server.port}/#/skills/project%3A${project}%3Atea/${project}`);
  await expect(current(page)).toHaveText("Skills");
  await page.locator("header").getByRole("link", { name: "Projects" }).click();
  await expect(title(page, "Handbook")).toBeVisible();
});

test("a narrow screen shows the menu as a list first, then one screen with a way back", async ({ admin: page, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const opener = page.getByRole("button", { name: "Open the menu" });
  await opener.click();
  await page.getByRole("link", { name: /^Settings, signed in as ada/ }).click();
  await expect(title(page, "Settings")).toBeVisible();
  await expect(menu(page).getByRole("link")).toHaveCount(entries.length);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("link", { name: "Back to chat" })).toBeVisible();

  const back = page.getByRole("link", { name: "Settings, back to the menu" });
  await menu(page).getByRole("link", { name: "Jobs" }).press("Enter");
  await expect(title(page, "Jobs")).toBeFocused();
  await expect(menu(page)).toHaveCount(0);
  await expect(opener).toHaveCount(1);
  await back.press("Enter");
  await expect(menu(page).getByRole("link", { name: "Jobs" })).toBeFocused();
  await menu(page).getByRole("link", { name: "Storage" }).click();
  await expect(title(page, "Storage")).toBeVisible();
  await page.goBack();
  await expect(menu(page).getByRole("link", { name: "Storage" })).toBeFocused();

  for (const [address, name] of [["memory", "Memory"], ["settings/models", "Models"], ["mcp", "MCP"]] as const) {
    await page.goto(`http://localhost:${server.port}/#/${address}`);
    await page.reload();
    await expect(title(page, name)).toBeVisible();
    await expect(back).toBeVisible();
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
  }
});

test("the title of a workspace stays readable beside both menus", async ({ admin: page, server }) => {
  const { core } = server;
  const workspace = await core.services.workspaceManager.createScratch(core.services.spaces.get(core.services.accounts.users()[0]?.id as string), "Garden shed plans");
  await page.goto(`http://localhost:${server.port}/#/workspaces/${workspace.id}`);
  for (const width of [801, 850, 960, 1100, 1101, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(title(page, "Garden shed plans")).toBeVisible();
    expect(await title(page, "Garden shed plans").evaluate((each) => each.scrollWidth <= each.clientWidth), `at ${width} px`).toBe(true);
  }
});

test("text that is not saved survives a window that becomes narrow", async ({ admin: page }) => {
  await page.getByRole("link", { name: /^Settings, signed in as ada/ }).click();
  const field = page.getByRole("textbox", { name: "Instructions for every conversation" });
  await field.fill("my draft");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Settings, back to the menu" })).toBeVisible();
  await expect(field).toHaveValue("my draft");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(field).toHaveValue("my draft");
  // The address was replaced, not added, so one step back leaves the settings.
  await page.goBack();
  await expect(box(page)).toBeVisible();
});

test("the side menu closes when its link leads to the screen that is already open", async ({ admin: page, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`http://localhost:${server.port}/#/settings`);
  await expect(title(page, "Settings")).toBeVisible();
  await page.getByRole("button", { name: "Open the menu" }).click();
  await page.getByRole("link", { name: /^Settings, signed in as ada/ }).click();
  await expect(page.locator(".sidebar-open")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open the menu" })).toBeFocused();
});

test("the focus goes to the title between a list and what it leads to", async ({ admin: page, server }) => {
  const { core } = server;
  await core.services.workspaceManager.createScratch(core.services.spaces.get(core.services.accounts.users()[0]?.id as string), "Shed");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`http://localhost:${server.port}/#/workspaces`);
    await page.getByRole("link", { name: "Shed", exact: true }).press("Enter");
    await expect(title(page, "Shed")).toBeFocused();
    await page.getByRole("link", { name: "All workspaces" }).press("Enter");
    await expect(title(page, "Workspaces")).toBeFocused();
  }
  // The menu beside a wide screen keeps the focus when its own entry leads back to the list.
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.getByRole("link", { name: "Shed", exact: true }).press("Enter");
  await menu(page).getByRole("link", { name: "Workspaces" }).press("Enter");
  await expect(title(page, "Workspaces")).toBeVisible();
  await expect(menu(page).getByRole("link", { name: "Workspaces" })).toBeFocused();
});
