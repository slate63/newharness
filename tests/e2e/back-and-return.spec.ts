import type { Page } from "@playwright/test";
import type { Script } from "../fixtures/fake-model.ts";
import { box, expect, send, test } from "./helpers.ts";

const phone = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
const dialogs = (page: Page) => page.locator("dialog[open]");
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const drawer = (page: Page) => page.locator(".sidebar-open");
const performance = (page: Page) => page.getByRole("button", { name: "Performance" });
const answer = (page: Page) => page.getByRole("article").getByText("Hello from the model.");
/** Waits until the browser's history holds this many steps for what lies over the screen. Where nothing ever did, nothing is written. */
const steps = (page: Page, count: number) => expect.poll(() => page.evaluate("history.state?.layers ?? 0")).toBe(count);

/** Two chats, the second of them open. */
async function twoChats(page: Page): Promise<{ first: string; second: string }> {
  await send(page, "The first chat");
  await expect(answer(page)).toBeVisible();
  const first = page.url();
  await page.evaluate("location.hash = '#/new'");
  await expect(answer(page)).toHaveCount(0);
  await send(page, "The second chat");
  await expect(answer(page)).toBeVisible();
  const second = page.url();
  await page.evaluate((to) => { location.hash = new URL(to).hash; }, first);
  await expect(page).toHaveURL(first);
  await page.evaluate((to) => { location.hash = new URL(to).hash; }, second);
  await expect(page).toHaveURL(second);
  await expect(answer(page)).toBeVisible();
  return { first, second };
}

test("Back closes the dialog, then the panel, and only then leaves the chat", async ({ admin: page, script }) => {
  const { first, second } = await twoChats(page);
  const writes: Script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Item", content: "See [a page](https://x.example/a)." } }] });
  script(writes);
  await page.setViewportSize(phone);
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await page.getByRole("article").getByRole("button", { name: /Item/ }).click();
  await expect(panel(page)).toBeVisible();
  await page.frameLocator("iframe.item-frame").getByRole("link", { name: "a page" }).click();
  await expect(dialogs(page)).toBeVisible();
  await steps(page, 2);
  await page.goBack();
  await expect(dialogs(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await steps(page, 1);
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(second);
  await steps(page, 0);
  await page.goBack();
  await expect(page).toHaveURL(first);
});

test("what is closed with its button leaves no step behind, and the focus goes back", async ({ admin: page }) => {
  const { first } = await twoChats(page);
  await page.setViewportSize(phone);
  // By key, because Safari gives a button that is clicked no focus.
  await performance(page).press("Enter");
  await expect(panel(page)).toBeVisible();
  await steps(page, 1);
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  await expect(performance(page)).toBeFocused();
  await performance(page).press("Enter");
  await page.getByRole("button", { name: "Close the side panel" }).click();
  await expect(performance(page)).toBeFocused();
  await steps(page, 0);
  await page.goBack();
  await expect(page).toHaveURL(first);
});

test("Back closes the menu, and after a link in it leads to the earlier chat at once", async ({ admin: page }) => {
  const { second } = await twoChats(page);
  await page.setViewportSize(phone);
  const opener = page.getByRole("button", { name: "Open the menu" });
  await opener.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await page.goBack();
  await expect(drawer(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page).toHaveURL(second);
  await steps(page, 0);
  await opener.click();
  await steps(page, 1);
  await drawer(page).getByRole("link", { name: /^Settings, signed in as ada/ }).click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(drawer(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(second);
  await expect(answer(page)).toBeVisible();
  await steps(page, 0);
});

test("a message being written stays, whatever Back closes or leaves", async ({ admin: page }) => {
  const { first } = await twoChats(page);
  await page.setViewportSize(phone);
  await box(page).fill("half a thought");
  await performance(page).click();
  await steps(page, 1);
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue("half a thought");
  await steps(page, 0);
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(box(page)).toHaveValue("");
  await page.goForward();
  await expect(box(page)).toHaveValue("half a thought");
});

test("a form that something was written in asks before Back closes it", async ({ admin: page, server }) => {
  await page.setViewportSize(phone);
  await page.goto(`http://localhost:${server.port}/#/skills`);
  const make = page.getByRole("button", { name: "Write a new skill" });
  await make.press("Enter");
  await steps(page, 1);
  await page.goBack();
  await expect(dialogs(page)).toHaveCount(0);
  await expect(make).toBeFocused();
  await steps(page, 0);

  await make.click();
  const name = dialogs(page).getByRole("textbox").first();
  const question = page.getByRole("dialog", { name: "Close without saving?" });
  await name.fill("tea");
  await steps(page, 1);
  await page.goBack();
  await expect(question).toBeVisible();
  await steps(page, 2);
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ ...(width === 390 ? phone : desk) });
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `test-results/back-pictures/question-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await page.setViewportSize(phone);
  await steps(page, 2);
  // Back once more takes back the question, not the form.
  await page.goBack();
  await expect(question).toHaveCount(0);
  await expect(name).toHaveValue("tea");
  await steps(page, 1);
  // The browser itself closes a dialog when Escape, or Back on Android, comes twice.
  for (const shown of [1, 0, 1, 0, 1]) {
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(shown);
    await expect(name).toHaveValue("tea");
    await expect(name).toBeVisible();
  }
  await question.getByRole("button", { name: "Close it" }).click();
  await expect(dialogs(page)).toHaveCount(0);
  await steps(page, 0);
  await expect(page).toHaveURL(/#\/skills$/);
});

test("on a wide screen Back goes to the address before, as ever", async ({ admin: page }) => {
  const { first } = await twoChats(page);
  await performance(page).click();
  await expect(panel(page)).toBeVisible();
  await steps(page, 0);
  await page.goBack();
  await expect(page).toHaveURL(first);
});

test("a page that comes back after a minute with a dead connection is connected again within 4 seconds", async ({ admin: page }) => {
  let connections = 0;
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    const mine = ++connections;
    const server = socket.connectToServer();
    // The first connection dies without a word: nothing gets through, and neither side is told.
    let dead = false;
    socket.onMessage((message) => { if (String(message).includes("server.info") && greeted && mine === 1) dead = true; if (!dead) server.send(message); });
    server.onMessage((message) => { if (!dead) socket.send(message); });
  });
  let greeted = false;
  await page.reload();
  await expect(box(page)).toBeVisible();
  await box(page).fill("half a thought");
  await page.waitForLoadState("networkidle");
  greeted = true;
  await page.evaluate(() => {
    const show = (state: string): void => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state }); document.dispatchEvent(new Event("visibilitychange")); };
    const now = Date.now.bind(Date);
    show("hidden");
    Date.now = () => now() + 60_000;
    show("visible");
  });
  await expect.poll(() => connections, { timeout: 4_000 }).toBe(2);
  await expect(box(page)).toHaveValue("half a thought");
  await page.keyboard.press("Enter");
  await expect(answer(page)).toBeVisible();
  expect(connections).toBe(2);
});
