import type { Page } from "@playwright/test";
import { box, expect, send, test } from "./helpers.ts";

const meter = (page: Page) => page.getByRole("button", { name: /^Context \d+% full/ });
const slider = (page: Page) => page.getByRole("slider", { name: "Compact when the window is this full" });
const level = (page: Page) => page.locator(".usage-mark").evaluate((mark) => Math.round(Number.parseFloat((mark as unknown as { style: { insetInlineStart: string } }).style.insetInlineStart)));
const settled = async (page: Page, text: string) => { await send(page, text); await expect(page.getByRole("button", { name: "Stop" })).toBeHidden(); };

test("a level chosen in the meter holds at once, and the next message compacts first", async ({ admin: page, script }) => {
  const asked: string[] = [];
  script((request) => {
    const last = String(request.messages.at(-1)?.content);
    if (!last.includes("about to be shortened")) return { text: `Reply. ${"word ".repeat(1600)}` };
    asked.push(last);
    return { text: "Goal: the short version.", delayMs: 500 };
  });
  for (let i = 0; i < 5; i++) { await settled(page, `message ${i}`); await expect(page.getByText(`message ${i}`)).toBeVisible(); await expect(page.getByRole("article", { name: "Assistant" })).toHaveCount(i + 1); }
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
  await expect(page.getByRole("article", { name: "Assistant" })).toBeVisible();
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
