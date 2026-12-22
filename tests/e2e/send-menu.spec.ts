import { box, expect, send, test } from "./helpers.ts";

test("resting on the send button offers a forked session, which leaves the first one alone", async ({ admin: page }) => {
  await send(page, "first question");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const first = page.url();
  const button = page.locator(".composer").getByRole("button", { name: "Send", exact: true });
  const menu = page.getByRole("menu", { name: "Ways to send" });
  await button.hover();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /forked/ })).toHaveAttribute("aria-disabled", "true");
  await page.mouse.move(10, 10);
  await expect(menu).toBeHidden();

  await box(page).fill("try it another way");
  await button.hover();
  await expect(menu).toBeInViewport({ ratio: 1 });
  // The writing goes on while the menu is open.
  await expect(box(page)).toBeFocused();
  await page.screenshot({ path: "test-results/send-menu.png" });
  await menu.getByRole("menuitem", { name: /forked/ }).click();
  await expect(page).not.toHaveURL(first);
  await expect(page.getByText("first question")).toBeVisible();
  await expect(page.getByText("try it another way")).toBeVisible();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  await expect(box(page)).toHaveValue("");
  await page.goto(first);
  await expect(page.getByText("first question")).toBeVisible();
  await expect(page.getByText("try it another way")).toHaveCount(0);

  // By keyboard, and a plain click still just sends.
  await box(page).fill("second question");
  await button.focus();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Send", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await button.click();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  expect(page.url()).toBe(first);
  // On a phone.
  await page.setViewportSize({ width: 375, height: 667 });
  await box(page).fill("third");
  await button.click({ button: "right" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/send-menu-phone.png" });
});
