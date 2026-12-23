import type { Page } from "@playwright/test";
import { FakeModel } from "../fixtures/fake-model.ts";
import { TestClient } from "../fixtures/client.ts";
import { box, expect, password, send, test } from "./helpers.ts";

const picker = (page: Page) => page.locator(".composer .picker-model");
const line = (page: Page) => page.locator(".next-model");
const choose = async (page: Page, name: string) => {
  await picker(page).click();
  await page.getByRole("menuitemradio", { name }).click();
};

test("another model is chosen in a chat, taken back, and answers from the next message on", async ({ admin: page, server, context }) => {
  const second = new FakeModel(() => ({ text: "Hello from the meadow." }));
  second.modelName = "meadow-with-a-rather-long-name-14b-instruct";
  second.contextSize = 16_384;
  const listener = await second.listen(0);
  try {
    const address = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    const ada = new TestClient(server.port);
    ada.password = password;
    await ada.signIn("signin", { username: "ada", password });
    await ada.connect();
    await ada.confirmed("models.saveConnection", { name: "Garden", kind: "llamacpp", address, scope: "shared", enabled: true, allowPrivate: true });
    await page.reload();
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    await expect(line(page)).toHaveCount(0);

    const other = await context.newPage();
    await other.goto(page.url());
    await expect(picker(other)).toHaveText("fake-model");

    await choose(page, second.modelName);
    await expect(picker(page)).toHaveText(second.modelName);
    await expect(line(page)).toContainText(new RegExp(`^From your next message, ${second.modelName}.* answers\\. It reads the chat again, about [\\d.,]+ tokens\\.`));
    // The other page learns it by itself.
    await expect(line(other)).toContainText("From your next message");
    await expect(picker(other)).toHaveText(second.modelName);

    for (const width of [1280, 390, 320]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      // The side bar slides away on a narrow screen.
      await page.waitForTimeout(400);
      await expect(picker(page)).toBeInViewport({ ratio: 1 });
      const places = await page.locator(".composer-row > :first-child, .composer .picker-model, .composer .meter").evaluateAll((all) => all.map((each) => { const { left, right } = each.getBoundingClientRect(); return [left, right]; }));
      for (const [index, [left]] of places.entries()) if (index > 0) expect(left).toBeGreaterThanOrEqual((places[index - 1]?.[1] ?? 0) - 0.5);
      if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/change-model/line-${width}-${colorScheme}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    await line(page).getByRole("button", { name: "Undo" }).click();
    await expect(line(page)).toHaveCount(0);
    await expect(line(other)).toHaveCount(0);
    await expect(picker(page)).toHaveText("fake-model");

    await choose(page, second.modelName);
    await expect(line(page)).toBeVisible();
    await send(page, "and now?");
    await expect(page.getByRole("article").getByText("Hello from the meadow.")).toBeVisible();
    await expect(page.getByText(`Answered by ${second.modelName} from here on`, { exact: true })).toBeVisible();
    await expect(page.locator(".message-reply .message-head strong")).toHaveText(["fake-model", second.modelName]);
    await expect(line(page)).toHaveCount(0);
    await expect(box(page)).toBeEnabled();
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: "test-results/change-model/after.png" });
    await page.reload();
    await expect(picker(page)).toHaveText(second.modelName);
  } finally { listener.closeAllConnections(); listener.close(); }
});
