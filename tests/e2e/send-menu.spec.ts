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
  // A command cannot be sent elsewhere, so the menu goes, and the button does not go on saying that it is open.
  await page.mouse.move(10, 10);
  await box(page).fill("words");
  await button.hover();
  await expect(menu).toBeVisible();
  await box(page).fill("/compact");
  await expect(menu).toHaveCount(0);
  await page.mouse.move(10, 10);
  await box(page).fill("words");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // On a phone.
  await page.setViewportSize({ width: 375, height: 667 });
  await box(page).fill("third");
  await button.click({ button: "right" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/send-menu-phone.png" });
});

test("while the fork is being made, the message is out of the box and cannot go to the first one too", async ({ admin: page, server }) => {
  await send(page, "first question");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const first = page.url();
  const menu = page.getByRole("menu", { name: "Ways to send" });
  const { disk } = server.core.services;
  const ensureRoom = disk.ensureRoom.bind(disk);
  let goOn: (problem?: Error) => void = () => undefined;
  disk.ensureRoom = async (...given) => { await new Promise<void>((resolve, reject) => { goOn = (problem) => (problem ? reject(problem) : resolve()); }); return ensureRoom(...given); };
  const fork = async (): Promise<void> => {
    await page.locator(".composer").getByRole("button", { name: "Send", exact: true }).hover();
    await menu.getByRole("menuitem", { name: /forked/ }).click();
    await expect(box(page)).toHaveValue("");
  };

  // It comes back when there is no fork.
  await box(page).fill("only for the fork");
  await fork();
  goOn(new Error("no room"));
  await expect(box(page)).toHaveValue("only for the fork");
  await page.mouse.move(10, 10);
  await fork();
  await box(page).press("Enter");
  await box(page).fill("written meanwhile");
  goOn();
  await expect(page).not.toHaveURL(first);
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  await expect(page.getByText("only for the fork")).toBeVisible();
  await page.goto(first);
  await expect(page.getByText("first question")).toBeVisible();
  await expect(page.getByText("only for the fork")).toHaveCount(0);
});

test.describe("by touch", () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });
  test("a long press opens the menu, and a tap or a swipe does not", async ({ admin: page, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium lets a test hold a finger down.");
    await send(page, "first question");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    // Safari on a phone sends no such event for a long press.
    await page.evaluate('window.addEventListener("contextmenu", (event) => { if (!event.isTrusted) return; event.preventDefault(); event.stopImmediatePropagation(); }, true)');
    const menu = page.getByRole("menu", { name: "Ways to send" });
    const button = page.locator(".composer").getByRole("button", { name: "Send", exact: true });
    const finger = await page.context().newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd", moved = 0): Promise<void> => {
      const { x, y, width, height } = (await button.boundingBox()) as { x: number; y: number; width: number; height: number };
      await finger.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: x + width / 2, y: y + height / 2 - moved }] });
    };
    await box(page).fill("by a long press");
    await touch("touchStart");
    await touch("touchMove", 40);
    await page.waitForTimeout(700);
    await expect(menu).toBeHidden();
    await touch("touchEnd");

    await touch("touchStart");
    await expect(menu).toBeInViewport({ ratio: 1 });
    await touch("touchEnd");
    // It stays when the finger is lifted, and nothing was sent.
    await page.waitForTimeout(300);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(box(page)).toHaveValue("by a long press");
    const first = page.url();
    await menu.getByRole("menuitem", { name: /forked/ }).tap();
    await expect(page).not.toHaveURL(first);
    await expect(page.getByText("by a long press")).toBeVisible();
    await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);

    // Other phones report it, and may do so before the page's own timing.
    await box(page).fill("by a reported press");
    const second = page.url();
    await touch("touchStart");
    await page.waitForTimeout(300);
    await button.dispatchEvent("contextmenu");
    await expect(menu).toBeVisible();
    await touch("touchEnd");
    await page.waitForTimeout(300);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(box(page)).toHaveValue("by a reported press");
    expect(page.url()).toBe(second);
    await page.keyboard.press("Escape");

    await box(page).fill("by a tap");
    await button.tap();
    await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(3);
    await expect(menu).toBeHidden();
  });
});
