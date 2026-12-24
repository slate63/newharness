import { expect, send, test } from "./helpers.ts";

test("each reply says what it read, wrote and took, and shows all of it on a click", async ({ admin: page, script }) => {
  script((_request, index) => (index === 0 ? { calls: [{ name: "find", args: { kind: "skills", query: "pelican" } }], delayMs: 40 } : { text: "There is no skill about pelicans here.", delayMs: 60 }));
  await send(page, "Find the pelican");
  await expect(page.getByRole("article").getByText("There is no skill about pelicans here.")).toBeVisible();
  const facts = page.getByRole("button", { name: /^Statistics of this reply/ });
  await expect(facts).toHaveText(/^[\d.,k]+ in · 20 out · [\d.]+ s$/);
  await facts.focus();
  await page.keyboard.press("Enter");
  const box = page.locator(".stats-box");
  const row = (name: string) => box.locator("dl div").filter({ has: page.getByText(name, { exact: true }) }).locator("dd");
  await expect(row("Requests to the model")).toHaveText("2");
  await expect(row("Tokens out")).toHaveText("20");
  await expect(row("Speed")).toHaveText("50 tokens/s");
  for (const name of ["Waiting for the model", "Until the first word", "Writing", "Tools and waiting for you", "In all"]) await expect(row(name)).toHaveText(/^[\d.]+ s$/);
  for (const [width, height] of [[1280, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    if (!(await box.isVisible())) await facts.click();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(box).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/reply-statistics/${width}-${colorScheme}.png`, animations: "disabled" });
    }
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(facts).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Performance" }).click();
  await expect(page.locator(".measures > li").first()).toContainText("This conversation");
  await expect(page.locator(".measures > li").first()).toContainText("Until the first word");
  await page.screenshot({ path: "test-results/reply-statistics/performance.png" });
  await page.reload();
  await expect(facts).toBeVisible();
});
