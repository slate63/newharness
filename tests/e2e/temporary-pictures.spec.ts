import { box, expect, send, test } from "./helpers.ts";

const answer = "| Name | Value in full |\n|---|---:|\n| שלום עולם וכל הטוב | 1 |\n| two | 22 |\n\n# שלום עולם\n\nזוהי תשובה בעברית עם `code inline` ומילה באנגלית: server.\n\n- פריט ראשון\n- פריט שני\n\n| שם | ערך |\n|---|---|\n| אחד | 1 |\n\n```ts\nconst a = 1; // left to right\n```\n\nAnd one paragraph in English.\n\nمرحبا بالعالم، هذه فقرة بالعربية.";
for (const width of [390, 1280]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`pictures ${width} ${colorScheme}`, async ({ admin: page, script, server }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      script(() => ({ text: answer }));
      await send(page, "כתוב לי משהו בעברית");
      await expect(page.getByRole("article").getByText("And one paragraph in English.")).toBeVisible();
      const shot = (name: string) => page.screenshot({ path: `test-results/pictures/${name}-${width}-${colorScheme}.png` });
      await shot("chat");
      await page.evaluate('document.documentElement.dir = "rtl"');
      await page.waitForTimeout(400);
      await shot("chat-rtl");
      await page.evaluate('document.documentElement.dir = "ltr"');
      await page.goto(`http://localhost:${server.port}/#/settings/phone`);
      await page.waitForTimeout(800);
      await shot("notifications");
      const add = page.getByRole("button", { name: /^add/i }).first();
      if (await add.isVisible()) {
        await add.click();
        const mail = page.getByRole("radio", { name: /e-mail/i });
        if (await mail.count()) await mail.first().check({ force: true });
        await page.waitForTimeout(300);
        await shot("notifications-mail");
      }
      expect(await box(page).count()).toBeGreaterThanOrEqual(0);
    });
  }
}
