import { join } from "node:path";
import { confirmPassword, expect, send, test } from "./helpers.ts";

test("a skill is scanned, installed only when confirmed, and started with a slash", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/skills`);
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
  script(() => ({ text: "Label written." }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "/release-label 2.0 Heron");
  await expect(page.getByRole("article").getByText("Label written.")).toBeVisible();
  expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("RELEASE 2.0 (Heron)");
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
