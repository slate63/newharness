import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Bring memories over" });
const line = (page: Page, text: string) => dialog(page).getByRole("listitem").filter({ hasText: text });
const tick = (page: Page, text: string) => line(page, text).getByRole("checkbox");
const open = async (page: Page) => {
  await page.evaluate(() => { location.hash = "#/memory"; });
  await page.getByRole("button", { name: "Bring memories over" }).click();
  await expect(dialog(page)).toBeVisible();
};
const read = async (page: Page, text: string) => { await dialog(page).getByRole("textbox", { name: "Paste the list here" }).fill(text); await dialog(page).getByRole("button", { name: "Read it" }).click(); };
const remember = async (page: Page, text: string) => {
  await page.evaluate(() => { location.hash = "#/memory"; });
  await page.getByRole("textbox", { name: "Something to remember" }).fill(text);
  await page.getByRole("button", { name: "Add a memory" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: text })).toBeVisible();
};
const shoot = async (page: Page, name: string) => {
  if (!process.env.NH_SCREENSHOTS) return;
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/memory-import/${name}-${width}-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
};
/** A word of its own for each number. */
const word = (index: number) => [...String(index + 1000)].map((digit) => ["ba", "de", "fi", "go", "ku", "la", "me", "ni", "po", "ru"][Number(digit)]).join("");
const prose = (count: number) => Array.from({ length: count }, (_, index) => `${`In part ${index + 1} I write at length about my days in Graz. `.repeat(36).trim()}`).join("\n\n");

test("a pasted list is read, changed, kept and taken back", async ({ admin: page }) => {
  await remember(page, "The user prefers metric units.");
  await open(page);
  await shoot(page, "empty");
  await read(page, [
    "- The user lives in Graz. (2025-03-14)", "- The user works as a nurse.", "- The user prefers metric units.",
    "- Always answer in one sentence.", "- The user's password is hunter22", `- The user ${"walks and ".repeat(55)}rests.`,
  ].join("\n"));
  await expect(dialog(page).getByRole("heading", { name: "6 read, 2 ticked" })).toBeFocused();
  await expect(tick(page, "lives in Graz")).toBeChecked();
  await expect(line(page, "lives in Graz")).toContainText("2025-03-14");
  await expect(tick(page, "metric units")).not.toBeChecked();
  await expect(line(page, "metric units")).toContainText("You have this");
  await expect(tick(page, "one sentence")).not.toBeChecked();
  await expect(line(page, "one sentence")).toContainText("Reads like an instruction. It may belong in your instructions.");
  await expect(line(page, "hunter22")).toContainText("Looks like a password, so it is not kept");
  await expect(tick(page, "hunter22")).toHaveCount(0);
  await expect(tick(page, "walks and")).toBeDisabled();
  await expect(line(page, "walks and")).toContainText("Too long. Shorten it to 500 characters.");
  await shoot(page, "list");
  await line(page, "walks and").getByRole("button", { name: /^Change: / }).click();
  await dialog(page).getByRole("textbox", { name: "Memory" }).fill("The user walks and rests.");
  await page.keyboard.press("Enter");
  await expect(tick(page, "walks and rests")).toBeChecked();
  await dialog(page).getByRole("button", { name: "None", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Keep 0 memories" })).toHaveAttribute("aria-disabled", "true");
  await dialog(page).getByRole("button", { name: "All", exact: true }).click();
  await tick(page, "one sentence").uncheck();
  await tick(page, "metric units").uncheck();
  // Leaving with an open list asks first.
  await page.keyboard.press("Escape");
  await expect(page.getByText("This list is not kept. Close it anyway?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await dialog(page).getByRole("button", { name: "Keep 3 memories" }).click();
  await expect(dialog(page).getByText("3 memories were kept.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Close" }).last().click();
  const kept = page.getByRole("listitem").filter({ hasText: "Brought over from Another assistant" });
  await expect(kept).toHaveCount(3);
  await shoot(page, "kept");
  // What was changed since stays.
  await kept.filter({ hasText: "nurse" }).getByRole("button", { name: /^Edit: / }).click();
  await page.getByRole("textbox", { name: "Something to remember" }).last().fill("The user works as a head nurse.");
  await page.getByRole("button", { name: "Save" }).click();
  await kept.filter({ hasText: "Graz" }).getByRole("button", { name: "Take back" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Take back" }).click();
  await expect(page.getByText("2 were removed. 1 stayed, because you changed it.")).toBeVisible();
  await expect(kept).toHaveCount(1);
});

test("the downloaded file comes back with nothing ticked, and memory being off is said", async ({ admin: page }) => {
  await remember(page, "The user lives in Graz.");
  await remember(page, "The user likes tea.");
  await page.getByRole("switch", { name: "Use memory" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download as Markdown" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^memories-\d{4}-\d\d-\d\d\.md$/);
  const file = { name: download.suggestedFilename(), mimeType: "text/markdown", buffer: await readFile(await download.path()) };
  await open(page);
  await expect(dialog(page).getByText("Memory is off, so these are not used until you turn it on.")).toBeVisible();
  await dialog(page).locator("input[type=file]").setInputFiles(file);
  await expect(dialog(page).getByRole("heading", { name: "2 read, 0 ticked" })).toBeVisible();
  await expect(dialog(page).getByText("You have this")).toHaveCount(2);
  await expect(dialog(page).getByRole("button", { name: "Split into facts" })).toHaveCount(0);
  await dialog(page).locator("input[type=file]").setInputFiles({ ...file, name: "photo.png" });
  await expect(dialog(page).getByText("Choose a .txt, .md, .json or .zip file of at most 5 MB.")).toBeVisible();
});

test("a long list is read in parts", async ({ admin: page }) => {
  await open(page);
  await read(page, Array.from({ length: 502 }, (_, index) => `- Fact ${index} is about ${word(index)}, ${word(index + 7)} and ${word(index * 3 + 1)}.`).join("\n"));
  await expect(dialog(page).getByText("500 of 502 were read. Keep these first, then read the next ones.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Keep 500 memories" }).click();
  await dialog(page).getByRole("button", { name: "Read the next 2" }).click();
  await expect(dialog(page).getByRole("heading", { name: "2 read, 2 ticked" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Keep 2 memories" }).click();
  await expect(dialog(page).getByText("2 memories were kept.")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: /^Read the next/ })).toHaveCount(0);
});

test("running text is split into facts, and Stop keeps what was found", async ({ admin: page, server }) => {
  let second = (): void => undefined;
  const reached = new Promise<void>((resolve) => { second = resolve; });
  server.model.utility = () => JSON.stringify({ facts: ["The user lives in Graz.", "Always write at length about Graz.", "The user lives in Vienna."] });
  await open(page);
  await read(page, prose(3).replaceAll("I write at length about my days", "I always write at length, I live"));
  await expect(dialog(page).getByText("Your text goes to 127.0.0.1.")).toBeVisible();
  await shoot(page, "split");
  // The second piece waits at the model until the test is over.
  const { engine } = server.core.services, take = engine.takeSlot.bind(engine);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let slots = 0;
  engine.takeSlot = async (...given) => { if (++slots === 2) { second(); await held; } return take(...given); };
  await dialog(page).getByRole("button", { name: "Split into facts" }).click();
  await reached;
  await expect(dialog(page).getByText("2 of 3")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Stop" }).click();
  release();
  await expect(tick(page, "The user lives in Graz.")).toBeChecked();
  await expect(tick(page, "Always write at length about")).not.toBeChecked();
  // What the first piece said is not kept twice. The others still stand as they were.
  await expect(tick(page, "In part 1 I").first()).not.toBeChecked();
  await expect(tick(page, "In part 2 I").first()).toBeChecked();
  await expect(line(page, "Vienna")).toHaveCount(0);
  await expect(dialog(page).getByText(/^2 facts were added below\..* 1 was left out, because it said something your text does not\.$/)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Split into facts" })).toBeVisible();
  await shoot(page, "facts");
});
