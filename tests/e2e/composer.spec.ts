import type { Page } from "@playwright/test";
import { box, expect, send, test } from "./helpers.ts";

/** The controls stand in one row under the message, the paperclip on the left and the rest on the right, below the send button. */
async function standsRight(page: Page, controls: string[]): Promise<void> {
  const place = async (selector: string) => {
    const found = await page.locator(`.composer ${selector}`).boundingBox();
    if (!found) throw new Error(`${selector} is not shown`);
    return { left: found.x, right: found.x + found.width, middle: found.y + found.height / 2 };
  };
  const row = await Promise.all([".composer-row > :first-child", ...controls].map(place));
  for (const [index, each] of row.entries()) {
    const before = row[index - 1];
    if (!before) continue;
    expect(each.left).toBeGreaterThanOrEqual(before.right - 0.5);
    expect(Math.abs(each.middle - before.middle)).toBeLessThan(3);
    if (index > 1) expect(each.left - before.right).toBeLessThan(12);
  }
  const button = await place(".composer-line > .button-primary");
  expect(Math.abs((row.at(-1)?.right ?? 0) - button.right)).toBeLessThan(12);
  await besideFirstLine(page);
}

/** The send button is level with the first line of the message and never over the text. */
async function besideFirstLine(page: Page): Promise<void> {
  const [area, button, line] = await Promise.all([box(page).boundingBox(), page.locator(".composer-line > .button-primary").boundingBox(), box(page).evaluate((element) => { const style = element.ownerDocument.defaultView?.getComputedStyle(element); if (!style) return 0; return parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2; })]);
  if (!area || !button) throw new Error("The message box is not shown");
  expect(Math.abs(button.y + button.height / 2 - (area.y + line))).toBeLessThan(4);
  expect(button.x).toBeGreaterThanOrEqual(area.x + area.width - 0.5);
}

test("send stands beside the message; model, reasoning and context on the right below it", async ({ admin: page, server }) => {
  const { connections } = server.core.services;
  const [connection] = connections.list((await import("../../packages/core/src/storage/secrets.ts")).SERVER_OWNER);
  connections.updateModel("ada", { connectionId: connection?.id as string, model: "fake-model" }, { reasoning: true });
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect(page.locator(".composer .picker-effort")).toBeVisible();
  await standsRight(page, [".picker:not(.picker-effort)", ".picker-effort"]);
  await page.screenshot({ path: "test-results/composer-new.png" });
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(page.locator(".composer .meter")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
  for (const [colorScheme, width, height] of [["dark", 1280, 800], ["light", 1280, 800], ["dark", 375, 740]] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height });
    // A phone has no room for the name of the model, which cannot be changed here.
    await standsRight(page, [...(width > 800 ? [".picker-fixed"] : []), ".picker-effort", ".meter"]);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/composer-${colorScheme}-${width}.png` });
  }
  await box(page).fill("one\ntwo\nthree\nfour\nfive");
  await besideFirstLine(page);
  await page.screenshot({ path: "test-results/composer-tall.png" });
  await box(page).fill("");
  // A long name gives way; it does not push the others over the paperclip.
  await page.locator(".composer .picker-fixed").evaluate((element) => { element.textContent = "a-model-with-a-very-long-name-indeed-70b-instruct-q4"; });
  await page.setViewportSize({ width: 900, height: 640 });
  await standsRight(page, [".picker-fixed", ".picker-effort", ".meter"]);
  await page.setViewportSize({ width: 320, height: 640 });
  await standsRight(page, [".picker-effort", ".meter"]);
  await page.locator(".composer .meter").click();
  await expect(page.getByRole("dialog", { name: "Context", exact: true })).toBeInViewport({ ratio: 1 });
});
