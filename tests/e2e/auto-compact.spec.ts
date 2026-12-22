import type { Page } from "@playwright/test";
import { box, expect, send, test } from "./helpers.ts";

const meter = (page: Page) => page.getByRole("button", { name: /^Context \d+% full/ });
const slider = (page: Page) => page.getByRole("slider", { name: "Compact when the window is this full" });
const level = (page: Page) => page.locator(".usage-mark").evaluate((mark) => Math.round(Number.parseFloat((mark as unknown as { style: { insetInlineStart: string } }).style.insetInlineStart)));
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
  await expect(page.getByRole("switch", { name: "Auto-compact" })).toBeChecked();
  await expect(slider(page)).toHaveValue("80");
  expect(await level(page)).toBe(80);
  await expect(page.locator(".level output")).toHaveText("80%, about 26.2k tokens");

  // By keyboard, in steps of five, without the browser and the server ever disagreeing.
  await slider(page).focus();
  for (const expected of ["75", "70"]) { await page.keyboard.press("ArrowLeft"); await expect(slider(page)).toHaveValue(expected); }
  await page.keyboard.press("Home");
  await expect(slider(page)).toHaveValue("30");
  await expect(page.locator(".level output")).toHaveText("30%, about 9,830 tokens");
  await expect(page.getByText("the next message compacts first")).toBeVisible();
  expect(await level(page)).toBe(30);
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

test("compact now takes what to keep, and the switch turns the rest off", async ({ admin: page, script }) => {
  const asked: string[] = [];
  script((request) => {
    const last = String(request.messages.at(-1)?.content);
    if (!last.includes("about to be shortened")) return { text: `Reply. ${"word ".repeat(1600)}` };
    asked.push(last);
    return { text: "Goal: kept." };
  });
  await settled(page, "one");
  await meter(page).click();
  await page.getByRole("switch", { name: "Auto-compact" }).click();
  await expect(slider(page)).toBeHidden();
  await expect(page.locator(".usage-mark")).toHaveCount(0);
  // The box sits inside the message form, whose draft must stay where it is.
  await page.keyboard.press("Escape");
  await box(page).fill("not sent yet");
  await meter(page).click();
  await page.getByLabel("What to keep (optional)").fill("port 8443");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "What fills the window" })).toBeHidden();
  await expect(page.getByText(/Earlier messages were compacted: from/)).toBeVisible();
  expect(asked.at(-1)).toContain("port 8443");
  await expect(box(page)).toHaveValue("not sent yet");
});

test("Escape leads back to the meter from every control in it", async ({ admin: page }) => {
  await settled(page, "one");
  const dialog = page.getByRole("dialog", { name: "What fills the window" });
  // Focused directly, because not every browser reaches buttons with Tab.
  for (const control of [null, dialog.getByRole("switch"), slider(page), dialog.getByRole("button", { name: "Compact now" })]) {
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
  // The box takes the focus once it is placed, which must not come between the slider and the key.
  await expect(page.getByRole("dialog", { name: "What fills the window" })).toBeFocused();
  await slider(page).focus();
  await page.keyboard.press("Home");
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
    const dialog = page.getByRole("dialog", { name: "What fills the window" });
    await expect(dialog).toContainText(/tokens used\. The model program does not say how large its window is, so NewHarness assumes 32\.8k\./);
    await expect(dialog).not.toContainText("of 32.8k");
    await expect(dialog.getByText("Free", { exact: true })).toHaveCount(0);
    await expect(page.locator(".level output")).toHaveText("80%");
  });
});

test("compact now shows its work, also to someone who had scrolled up", async ({ admin: page, script }) => {
  script((request) => (String(request.messages.at(-1)?.content).includes("about to be shortened") ? { text: "Goal: short.", delayMs: 1500 } : { text: `Reply. ${"word ".repeat(1600)}` }));
  for (let i = 0; i < 2; i++) await settled(page, `message ${i}`, i + 1);
  await page.locator("#conversation").hover();
  await page.mouse.wheel(0, -4000);
  await expect(page.getByRole("button", { name: "Jump to the latest" })).toBeVisible();
  await meter(page).click();
  await page.getByRole("dialog", { name: "What fills the window" }).getByRole("button", { name: "Compact now" }).click();
  await expect(page.getByText("Compacting earlier messages to make room")).toBeInViewport();
  await expect(page.getByText(/Earlier messages were compacted: from/)).toBeInViewport();
});
