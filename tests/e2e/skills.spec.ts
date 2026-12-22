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

test("the skills of a chat are in the context popover, and closing one works by keyboard and by touch", async ({ admin: page, server, script }) => {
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
  await section.getByRole("button", { name: "Switch from release-label to another skill" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(popover).toBeVisible();

  await section.getByRole("button", { name: "Stop following release-label" }).focus();
  await page.keyboard.press("Enter");
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(popover).toBeVisible();
  await expect(popover).toBeFocused();
  await expect(section).toContainText(/\d+ tokens are freed at the next compact/);
  await expect(page.locator("[aria-live=polite]")).toContainText("Stopped following release-label.");
  await expect(meter).toHaveAccessibleName(/% full$/);

  await page.keyboard.press("Escape");
  await send(page, "/release-label 2.1 Egret");
  await expect(meter).toHaveAccessibleName(/, following 1 skill$/);
  await expect(page.getByRole("article").getByText("Label written.")).toHaveCount(2);
  await meter.click();
  // A finger lands as a click without a hover, so the plain event is what matters here.
  await section.getByRole("button", { name: "Stop following release-label" }).dispatchEvent("click");
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(popover).toBeVisible();
});
