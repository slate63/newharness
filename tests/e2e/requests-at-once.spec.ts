import type { Page } from "@playwright/test";
import { confirmPassword, expect, test } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Edit connection" });
const field = (page: Page) => dialog(page).getByLabel("Requests at once");

test("how many requests a model gets at once is set on its connection, next to what its program offers", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/models`);
  const edit = page.getByRole("article").first().getByRole("button", { name: "Edit" });
  await edit.click();
  await dialog(page).getByText("Custom settings", { exact: true }).click();
  await expect(field(page)).toHaveValue("1");
  // This program does not say how many it offers.
  await expect(dialog(page).getByText(/The model program offers/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  server.model.slots = 4;
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect.poll(() => server.core.services.connections.list("server")[0]?.offeredAtOnce).toBe(4);
  await edit.click();
  // By keyboard alone: open the folded part, then go to the field.
  await dialog(page).locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByText("The model program offers 4.")).toBeVisible();
  await expect(field(page)).toHaveValue("1");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("17");
  await expect(field(page)).toHaveAttribute("aria-invalid", "true");
  await expect(dialog(page).getByRole("button", { name: "Save and test" })).toHaveAttribute("aria-disabled", "true");
  await field(page).fill("8");
  await expect(dialog(page).getByText("The model program offers 4. The server uses no more than 4.")).toBeVisible();

  for (const [size, width, height] of [["wide", 1280, 900], ["narrow", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await field(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/requests-at-once/${size}-${colorScheme}.png` });
    }
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), size).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await field(page).fill("3");
  await expect(dialog(page).getByText(/The server uses no more than/)).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Save and test" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await confirmPassword(page);
  await expect(dialog(page)).toHaveCount(0);

  await page.reload();
  await edit.click();
  await expect(field(page)).toHaveValue("3");
  expect(server.core.services.connections.list("server")[0]?.custom).toMatchObject({ requestsAtOnce: 3 });
});
