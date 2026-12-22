import { box, expect, send, test } from "./helpers.ts";

test("a message sent while the model works waits in sight, can be taken back, and is then read", async ({ admin: page, script }) => {
  script((request) => {
    const all = JSON.stringify(request.messages);
    return all.includes("The user answered") ? { text: all.includes("use blue") ? "Blue it is." : "Done." } : { calls: [{ name: "ask_user", args: { question: "Which size?" } }] };
  });
  await send(page, "make a sign");
  await expect(page.locator(".dock").getByText("Which size?").first()).toBeVisible();
  const composer = page.locator(".composer");
  // Nothing written: the button stops. With text, it sends, and stop is still there.
  await expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(composer.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await box(page).fill("use red");
  await expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const waiting = page.getByRole("list", { name: "Messages not read yet" });
  await expect(waiting.getByText("use red")).toBeVisible();
  await page.screenshot({ path: "test-results/send-while-working.png" });
  await waiting.getByRole("button", { name: "Take back" }).click();
  await expect(waiting).toHaveCount(0);
  await expect(box(page)).toHaveValue("use red");
  await send(page, "use blue");
  await expect(waiting.getByText("use blue")).toBeVisible();
  // It is still there after the page is opened anew.
  await page.reload();
  await expect(waiting.getByText("use blue")).toBeVisible();
  await box(page).fill("/compact");
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(composer.getByRole("button", { name: "Stop" })).toBeInViewport({ ratio: 1 });
  const [stop, go] = await Promise.all(["Stop", "Send"].map((name) => composer.getByRole("button", { name, exact: true }).boundingBox()));
  expect((go?.x ?? 0) - ((stop?.x ?? 0) + (stop?.width ?? 0))).toBeGreaterThan(3);
  await page.screenshot({ path: "test-results/send-while-working-phone.png" });
  await page.setViewportSize({ width: 1280, height: 760 });
  await box(page).fill("");
  const card = page.locator(".dock");
  await card.getByRole("textbox").first().fill("large");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Blue it is.")).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByText("use blue")).toHaveCount(1);
});
