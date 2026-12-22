import { join } from "node:path";
import type { Page } from "@playwright/test";
import { confirmPassword, expect, send, test } from "./helpers.ts";

async function install(page: Page, port: number) {
  await page.goto(`http://localhost:${port}/#/skills`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /upload/i }).first().click();
  const menu = page.getByRole("menuitem", { name: /file/i });
  if (await menu.first().isVisible().catch(() => false)) await menu.first().click();
  await (await chooser).setFiles(join(import.meta.dirname, "../fixtures/skills/release-label/SKILL.md"));
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByText("release-label").first()).toBeVisible();
  await dialog.getByRole("button", { name: /^install/i }).click();
  await confirmPassword(page);
  await expect(page.getByText("release-label is installed.")).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
}

test("a skill is scanned, installed only when confirmed, and started with a slash", async ({ admin: page, server, script }) => {
  await install(page, server.port);
  script(() => ({ text: "Label written." }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "/release-label 2.0 Heron");
  await expect(page.getByRole("article").getByText("Label written.")).toBeVisible();
  expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("RELEASE 2.0 (Heron)");
});

test("the skills of a chat are in the context popover, and closing one works by keyboard", async ({ admin: page, server, script }) => {
  await install(page, server.port);
  script(() => ({ text: "Label written." }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "/release-label 2.0 Heron");
  const meter = page.getByRole("button", { name: /^Context \d+% full/ });
  await expect(meter).toHaveAccessibleName(/, following 1 skill$/);
  await expect(page.getByRole("article").getByText("Label written.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop following release-label" })).toHaveCount(0);

  await meter.focus();
  await page.keyboard.press("Enter");
  const popover = page.getByRole("dialog", { name: "What fills the window" });
  const section = popover.getByRole("region", { name: "Skills in this chat" });
  await expect(section.getByRole("listitem")).toContainText(/release-label.*About \d+ tokens/);
  await section.getByRole("button", { name: "Switch from release-label to another skill" }).press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(popover).toBeVisible();
  await expect(section.getByRole("button", { name: "Switch from release-label to another skill" })).toBeFocused();

  await section.getByRole("button", { name: "Stop following release-label" }).focus();
  await page.keyboard.press("Enter");
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(popover).toBeVisible();
  await expect(popover).toBeFocused();
  await expect(section).toContainText(/\d+ tokens are freed at the next compact/);
  await expect(page.locator("[aria-live=polite]")).toContainText("Stopped following release-label.");
  await expect(meter).toHaveAccessibleName(/% full$/);

  await page.keyboard.press("Escape");
  await expect(meter).toBeFocused();
});

test.describe("on a small touch screen", () => {
  test.use({ viewport: { width: 390, height: 560 }, hasTouch: true });
  test("skills are switched and closed by touch, and the whole menu can be reached", async ({ admin: page, server, script }) => {
    await install(page, server.port);
    script((_request, index) => (index === 0 ? { calls: [{ name: "activate_skill", args: { name: "spreadsheets" } }] } : { text: "Label written." }));
    await page.goto(`http://localhost:${server.port}/#/new`);
    await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
    await send(page, "/release-label 2.0 Heron");
    await expect(page.getByRole("article").getByText("Label written.")).toBeVisible();
    const meter = page.getByRole("button", { name: /^Context \d+% full/ });
    await expect(meter).toHaveAccessibleName(/, following 2 skills$/);
    await meter.tap();
    const section = page.getByRole("region", { name: "Skills in this chat" });
    const menu = page.getByRole("menu");
    for (const name of ["release-label", "spreadsheets"]) {
      const button = section.getByRole("button", { name: `Switch from ${name} to another skill` });
      // Halfway down the screen the menu fits on neither side of its button.
      await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await button.tap();
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      const place = await menu.boundingBox();
      expect(place?.y).toBeGreaterThanOrEqual(0);
      expect((place?.y ?? 0) + (place?.height ?? 0)).toBeLessThanOrEqual(560);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(button).toBeFocused();
    }
    for (const name of ["release-label", "spreadsheets"]) await section.getByRole("button", { name: `Stop following ${name}` }).tap();
    await expect(section.getByRole("listitem")).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "What fills the window" })).toBeVisible();
    for (const name of ["release-label", "spreadsheets"]) await expect(page.locator("[aria-live=polite]")).toContainText(`Stopped following ${name}.`);
  });
});

test("a skill started on another branch does not look as if it were followed here", async ({ admin: page, server, script }) => {
  await install(page, server.port);
  script(() => ({ text: "Label written." }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "hello there");
  await expect(page.getByRole("article").getByText("Label written.")).toBeVisible();
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("/release-label 2.0 Heron");
  await page.getByRole("button", { name: "Send edited message" }).click();
  const meter = page.getByRole("button", { name: /^Context \d+% full/ });
  await expect(meter).toHaveAccessibleName(/, following 1 skill$/);
  await page.getByRole("button", { name: "Previous version" }).first().click();
  await expect(meter).toHaveAccessibleName(/% full$/);
  await meter.click();
  const row = page.getByRole("region", { name: "Skills in this chat" }).getByRole("listitem");
  await expect(row).toContainText("Not in use here");
  await expect(row.getByRole("button")).toHaveCount(1);
});

test("the skill for planning in parallel is there from the start, and shows its map in a chat", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/skills`);
  await page.getByRole("link", { name: /plan-in-parallel/ }).click();
  await expect(page.getByRole("region", { name: "Instructions" })).toContainText("# Plan in parallel");
  await page.getByText("examples/research.md", { exact: true }).click();
  await expect(page.getByText("# Example: compare three ways to heat a workshop")).toBeVisible();
  script(() => ({ text: "| Task | Helper | Needs | Files |\n|---|---|---|---|\n| home | builder | nothing | home.html |\n\nI can carry this out as agent work." }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "/plan-in-parallel a site with five pages");
  await expect(page.getByRole("cell", { name: "home.html" })).toBeVisible();
  // On a phone the short words of the map stay whole.
  await page.setViewportSize({ width: 390, height: 800 });
  for (const role of ["columnheader", "cell"] as const) for (const cell of await page.getByRole(role).all()) expect((await cell.boundingBox())?.height).toBeLessThan(45);
  expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("Make only the table, and offer to continue as agent work");
});
