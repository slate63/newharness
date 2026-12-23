import { expect, send, test } from "./helpers.ts";

test("work that stands still is paused with its reason, and one button lets it go on", async ({ admin: page, script }) => {
  let found = false;
  script((_request, index) => (found ? { text: "Found it at last." } : { calls: [{ name: "find", args: { kind: "skills", query: `pelican ${index % 2}` } }] }));
  await send(page, "Find the pelican");
  const pause = page.locator(".notice", { hasText: "Paused after 50 steps, because the last ones brought nothing new." });
  await expect(pause).toBeVisible({ timeout: 45_000 });
  await expect(pause).not.toContainText("You stopped");
  await expect(page.getByText("The assistant was told that its last steps brought nothing new")).toHaveCount(1);
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(pause.getByRole("button", { name: "Go on" })).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: `test-results/go-on-${width}-${colorScheme}.png`, animations: "disabled" });
    }
  }
  found = true;
  await pause.getByRole("button", { name: "Go on" }).click();
  await expect(page.getByRole("article").getByText("Found it at last.")).toBeVisible();
  await expect(pause).toHaveCount(0);
  await expect(page.getByText("You let the work go on")).toHaveCount(1);
  await page.screenshot({ path: "test-results/go-on-after.png" });
});
