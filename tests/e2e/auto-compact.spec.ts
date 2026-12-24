import type { Page } from "@playwright/test";
import { box, expect, send, test } from "./helpers.ts";

const meter = (page: Page) => page.getByRole("button", { name: /^Context \d+% full/ });
const slider = (page: Page) => page.getByRole("slider", { name: "Compact when the window is this full" });
const level = (page: Page) => page.getByRole("combobox", { name: "Auto-compact at" });
const row = (page: Page, name: string) => page.locator(".context-rows > div").filter({ has: page.getByRole("term").filter({ hasText: name }) });
/** Sends the `count`th message and waits for its reply. Stop also stays hidden until the reply starts, so the reply comes first. */
const settled = async (page: Page, text: string, count = 1) => {
  await send(page, text);
  await expect(page.getByRole("article", { name: "Assistant" })).toHaveCount(count);
  await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
};

test("a level chosen in the meter holds at once, and the next message compacts first", async ({ admin: page, script }) => {
  const asked: string[] = [];
  script((request) => {
    const last = String(request.messages.at(-1)?.content);
    if (!last.includes("about to be shortened")) return { text: `Reply. ${"word ".repeat(1600)}` };
    asked.push(last);
    return { text: "Goal: the short version.", delayMs: 500 };
  });
  for (let i = 0; i < 5; i++) await settled(page, `message ${i}`, i + 1);
  await meter(page).click();
  await expect(level(page)).toHaveValue("80");
  await expect(level(page).locator("option:checked")).toHaveText("26.2k (80%)");
  await expect(row(page, "Kept free for compacting")).toContainText("20.0%");
  await expect(page.locator(".context-foot")).toContainText(/Compacts (in|soon)/);

  await level(page).selectOption("30");
  await expect(level(page).locator("option:checked")).toHaveText("9.8k (30%)");
  await expect(page.getByText("the next message compacts first")).toBeVisible();
  await expect(page.locator(".context-foot")).toContainText("Compacts next");
  await expect(row(page, "Free space")).toContainText("0.0%");
  expect(asked).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByText("The next message compacts earlier messages first.")).toBeVisible();

  await send(page, "the newest message");
  await expect(page.getByText("Compacting earlier messages to make room")).toBeVisible();
  await expect(page.getByText(/Earlier messages were compacted: from .+ to .+ tokens, .+ freed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
  expect(asked).toHaveLength(1);
  await page.getByText("Read the summary").click();
  await expect(page.getByText("Goal: the short version.")).toBeVisible();

  // The choice is the person's, so Settings shows the same one.
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(slider(page)).toHaveValue("30");
  await expect(page.locator(".level output")).toHaveText("30%");
  await slider(page).fill("65");
  await page.reload();
  await expect(slider(page)).toHaveValue("65");
});

test("/compact takes what to keep, and Off turns the rest off", async ({ admin: page, script }) => {
  const asked: string[] = [];
  script((request) => {
    const last = String(request.messages.at(-1)?.content);
    if (!last.includes("about to be shortened")) return { text: `Reply. ${"word ".repeat(1600)}` };
    asked.push(last);
    return { text: "Goal: kept." };
  });
  await settled(page, "one");
  await meter(page).click();
  await level(page).selectOption({ label: "Off" });
  await expect(page.locator(".context-foot")).toContainText("Auto-compact is off");
  await expect(row(page, "Kept free for compacting")).toHaveCount(0);
  // The panel sits inside the message form, whose draft must stay where it is.
  await page.keyboard.press("Escape");
  await box(page).fill("not sent yet");
  await meter(page).click();
  await expect(level(page)).toHaveValue("off");
  await page.getByRole("button", { name: "Compact now" }).last().click();
  await expect(page.getByRole("dialog", { name: "Context", exact: true })).toBeHidden();
  await expect(page.getByText(/Earlier messages were compacted: from/)).toBeVisible();
  await expect(box(page)).toHaveValue("not sent yet");
  await settled(page, "two", 2);
  await send(page, "/compact port 8443");
  await expect(page.getByText(/Earlier messages were compacted: from/)).toHaveCount(2);
  expect(asked.at(-1)).toContain("port 8443");
});

test("Escape leads back to the meter from every control in it", async ({ admin: page }) => {
  await settled(page, "one");
  const dialog = page.getByRole("dialog", { name: "Context", exact: true });
  // Focused directly, because not every browser reaches buttons with Tab.
  for (const control of [null, level(page), dialog.locator("summary").first(), dialog.getByRole("button", { name: "Compact now" })]) {
    await meter(page).focus();
    await page.keyboard.press("Enter");
    // The box takes the focus once it is placed.
    await expect(dialog).toBeFocused();
    if (control) { await control.focus(); await expect(control).toBeFocused(); }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(meter(page)).toBeFocused();
  }
});

test("during a reply, the meter and the line above the message box promise the same", async ({ admin: page, script }) => {
  let slow = false;
  script(() => (slow ? { text: "slow", delayMs: 2500 } : { text: `Reply. ${"word ".repeat(1600)}` }));
  for (let i = 0; i < 5; i++) await settled(page, `message ${i}`, i + 1);
  slow = true;
  await send(page, "a slow one");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await meter(page).click();
  await level(page).selectOption("30");
  await expect(page.locator(".context-note")).toContainText("compacts before the next step or your next message");
  await expect(page.locator(".context-warning")).toContainText("compacted before the next step or your next message");
  await expect(page.getByRole("button", { name: "Stop" })).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".context-note")).toContainText("the next message compacts first");
  await expect(page.locator(".context-warning")).toContainText("The next message compacts earlier messages first.");
});

test.describe("with a model program that does not say how large its window is", () => {
  test.use({ saysWindow: false });
  test("the size is called assumed", async ({ admin: page }) => {
    await settled(page, "one");
    await meter(page).click();
    const dialog = page.getByRole("dialog", { name: "Context", exact: true });
    await expect(dialog).toContainText("The model program does not say how large its window is, so NewHarness assumes 32.8k.");
    await expect(dialog.getByText("Free space")).toHaveCount(0);
    await expect(level(page).locator("option:checked")).toHaveText("80%");
  });
});

test("compact now shows its work, also to someone who had scrolled up", async ({ admin: page, script }) => {
  // The pause comes before each of the three pieces of the answer, and all of it has to fit well into the five seconds a check waits.
  script((request) => (String(request.messages.at(-1)?.content).includes("about to be shortened") ? { text: "Goal: short.", delayMs: 700 } : { text: `Reply. ${"word ".repeat(1600)}` }));
  for (let i = 0; i < 2; i++) await settled(page, `message ${i}`, i + 1);
  await page.locator("#conversation").hover();
  await page.mouse.wheel(0, -4000);
  await expect(page.getByRole("button", { name: "Jump to the latest" })).toBeVisible();
  await meter(page).click();
  await page.getByRole("dialog", { name: "Context", exact: true }).getByRole("button", { name: "Compact now" }).click();
  await expect(page.getByText("Compacting earlier messages to make room")).toBeInViewport();
  await expect(page.getByText(/Earlier messages were compacted: from/)).toBeInViewport();
});

test("a window that changes size leaves the focus where it is", async ({ admin: page }) => {
  await settled(page, "one");
  await meter(page).click();
  const dialog = page.getByRole("dialog", { name: "Context", exact: true });
  await expect(dialog).toBeFocused();
  await box(page).evaluate((element) => (element as unknown as { focus: () => void }).focus());
  await page.keyboard.type("abc");
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await page.keyboard.type("def");
  await expect(box(page)).toHaveValue("abcdef");
});

test("the panel shows what fills the window, adds up, and opens its lists by keyboard", async ({ admin: page }) => {
  await settled(page, "one");
  await meter(page).click();
  const dialog = page.getByRole("dialog", { name: "Context", exact: true });
  for (const name of ["Messages", "Built-in tools", "System prompt", "Free space"]) await expect(row(page, name)).toContainText(/\d%/);
  const shares = await dialog.locator(".context-share").allInnerTexts();
  expect(shares.map((text) => Number.parseFloat(text)).filter(Number.isFinite).reduce((sum, share) => sum + share, 0)).toBeCloseTo(100, 0);
  await expect(row(page, "MCP tools (on demand)")).toContainText("takes no room now");
  const list = dialog.locator("details").filter({ hasText: "MCP tools (on demand)" });
  await list.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(list.getByRole("listitem").first()).toBeVisible();
  await expect(list.locator("summary span").last()).toHaveText(String(await list.getByRole("listitem").count()));
  for (const [theme, width, height] of [["light", 1280, 900], ["dark", 1280, 900], ["dark", 375, 740]] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height });
    await expect(dialog.getByRole("button", { name: "Compact now" })).toBeInViewport();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: `test-results/context-panel-${theme}-${width}.png` });
  }
});
