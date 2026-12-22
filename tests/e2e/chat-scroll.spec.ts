import { box, expect, send, test } from "./helpers.ts";

const long = `${"A paragraph that takes some room on the screen. ".repeat(12)}\n\n`.repeat(12);

for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 700 }]) {
  test(`a long chat with tool steps scrolls by itself and never the page, ${size.width} wide`, async ({ admin: page, script }) => {
    await page.setViewportSize(size);
    // Each finished step carries a word only screen readers get. It once made the page as tall as the whole chat.
    script((request) => (request.messages.at(-1)?.role === "tool" ? { text: `${long}The end.` } : { text: long, calls: [{ name: "find", args: { kind: "skills", query: "write" } }] }));
    await send(page, "go");
    await expect(page.getByRole("article").getByText("The end.")).toBeVisible();
    await expect(page.locator("#conversation .tool .visually-hidden")).toHaveCount(1);
    const chat = page.locator("#conversation");
    const whole = page.locator("html");
    const before = await box(page).boundingBox();
    for (const top of [0, 1_000_000]) {
      await chat.evaluate((element, value) => { element.scrollTop = value; }, top);
      expect(await whole.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
      expect(await whole.evaluate((element) => { element.scrollTop = 5000; return element.scrollTop; })).toBe(0);
      expect((await box(page).boundingBox())?.y).toBe(before?.y);
    }
    await chat.evaluate((element) => { element.scrollTop = 0; });
    await chat.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(() => chat.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  });
}
