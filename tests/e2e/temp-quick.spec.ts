import { box, expect, send, test } from "./helpers.ts";

// TEMPORARY: the small page in a plain browser.
test("a small chat in a browser", async ({ admin: page, server, context }) => {
  await page.setViewportSize({ width: 560, height: 520 });
  await page.goto(`http://localhost:${server.port}/?view=quick`);
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  for (const [name, width, scheme] of [["wide-light", 1280, "light"], ["wide-dark", 1280, "dark"], ["phone-light", 390, "light"], ["phone-dark", 390, "dark"], ["small-light", 560, "light"]] as const) {
    await page.setViewportSize({ width, height: 520 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `test-results/quick-${name}.png` });
  }
  await send(page, "hello [another chat](#/c/abc)");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  for (const [name, width, scheme] of [["wide-light", 1280, "light"], ["phone-dark", 390, "dark"], ["small-light", 560, "light"]] as const) {
    await page.setViewportSize({ width, height: 520 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `test-results/quick-reply-${name}.png` });
  }
  await send(page, "and again");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  const id = await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash);
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open in the window" }).click();
  const whole = await opened;
  await expect(whole.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  await expect(whole.locator(".sidebar")).toHaveCount(1);
  expect(whole.url()).toBe(`http://localhost:${server.port}/${id}`);
  await expect(page.getByText("What are you working on?")).toBeVisible();
  // Another person signs in: nothing of the first one stays.
  await box(page).fill("secret of ada");
  await whole.evaluate(async () => { await (globalThis as unknown as { fetch(to: string, options: object): Promise<unknown> }).fetch("/api/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); });
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("an item that the model makes is shown in the window, not here", async ({ admin: page, server, script }) => {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "html", title: "Item", content: "<h1>Heading</h1>" } }] }));
  await page.goto(`http://localhost:${server.port}/?view=quick`);
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await expect(page.getByText("Open the chat in the window to see this.")).toBeVisible();
  await expect(page.locator(".panel")).toHaveCount(0);
  await page.screenshot({ path: "test-results/quick-item.png" });
});
