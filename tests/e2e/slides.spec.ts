import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const attack = `<script>document.title = "taken"</script><img src="x" onerror="document.title = 'taken'">`;
const talk = `---
title: Harbour
---
# The new harbour
For the *council*
Notes:
Say hello.
  Wait for quiet.
---
## What it costs
### Now
- 2 million a year
- [the plan](https://harbour.example/plan)
### Later

| Year | Cost |
|---|---:|
| 2027 | 3 |

${attack}
---
## Thanks
$x^2$ questions?
Notes:
Thank the pilots.`;
const budget = `Item,Price [number],Paid [yes/no],Due [date]
Rent,950,yes,2027-01-01
<img src=x onerror=alert(1)>,50,no,
Total,=SUM(B2:B3),,`;

const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const frame = (page: Page) => page.frameLocator("iframe.item-frame:not(.item-frame-next)");
const slide = (within: Page | ReturnType<typeof frame>, number: number, count = 3) => within.getByRole("region", { name: `Slide ${number} of ${count}`, exact: true });
const ratio = (box: Locator) => box.evaluate((element) => element.clientWidth / element.clientHeight);
const picture = async (page: Page, name: string) => { if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/slides/${name}.png`, animations: "disabled" }); };

/** Puts an item into a new chat and opens it beside the chat. */
async function show(page: Page, server: TestServer, type: "slides" | "sheet" | "markdown", content: string) {
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const { id: conversationId } = await client.call("conversations.create", { kind: "chat" });
  // Made by the assistant, so that what a person writes is a version of its own.
  const { accounts, spaces, panel: items } = server.core.services;
  const item = items.create(spaces.get(accounts.users()[0]!.id), conversationId, { type, title: "Talk", content, language: "" });
  await page.goto(`http://localhost:${server.port}/#/c/${conversationId}`);
  await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();
  await expect(panel(page)).toBeVisible();
  return { client, of: { conversationId, id: item.id }, hash: item.versions[0]!.hash };
}
const menu = (page: Page) => panel(page).getByRole("button", { name: "More for Talk" }).click();
const link = (page: Page) => page.getByRole("menuitem", { name: /^Present/ });
/** Opens the tab, and fails the test at an error in it or when it asks for more than its own files. */
async function present(page: Page, server: TestServer): Promise<{ tab: Page; problems: string[] }> {
  const problems: string[] = [];
  const watch = (tab: Page) => {
    tab.on("pageerror", (error) => problems.push(error.message));
    tab.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) problems.push(message.text()); });
    tab.on("request", (request) => { if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(`http://localhost:${server.port}/panel`)) problems.push(request.url()); });
  };
  page.context().once("page", watch);
  await menu(page);
  await expect(link(page)).toHaveAttribute("href", /\/panel\//);
  await picture(page, `menu-${page.viewportSize()!.width}`);
  const opened = page.context().waitForEvent("page");
  await link(page).click();
  const tab = await opened;
  await expect(tab.getByRole("status")).toBeVisible();
  return { tab, problems };
}

test("slides stand below each other with their notes, and run nothing", async ({ admin: page, server }) => {
  await show(page, server, "slides", talk);
  const shown = frame(page);
  await expect(shown.getByRole("region")).toHaveCount(3);
  await expect(slide(shown, 1).getByRole("heading", { name: "The new harbour" })).toBeVisible();
  await expect(slide(shown, 1).getByText("Say hello.\n  Wait for quiet.")).toBeVisible();
  await expect(slide(shown, 2).locator(".slide-columns > *")).toHaveCount(2);
  await expect(slide(shown, 2).locator(".slide-notes")).toHaveCount(0);
  await expect(slide(shown, 3).locator(".katex").first()).toBeAttached();
  await expect(shown.locator("script:not([src]):not(#item), img")).toHaveCount(0);
  for (const number of [1, 2, 3]) expect(await ratio(slide(shown, number).locator(".slide-box"))).toBeCloseTo(16 / 9, 1);
  await slide(shown, 2).getByRole("link", { name: "the plan" }).click();
  await expect(page.getByRole("dialog", { name: "Open this link?" })).toContainText("https://harbour.example/plan");
  await page.getByRole("button", { name: "Cancel" }).click();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(slide(shown, 1)).toBeVisible();
    await expect(shown.locator(`html[data-theme=${colorScheme}]`)).toBeAttached();
    await picture(page, `show-${width}-${colorScheme}`);
  }
});

test("slides are presented in a tab of their own, by keys and taps", async ({ admin: page, server }) => {
  await show(page, server, "slides", talk);
  await page.setViewportSize({ width: 390, height: 800 });
  const { tab, problems } = await present(page, server);
  const at = async (number: number) => {
    await expect(tab.getByRole("status")).toHaveText(`${number} / 3`);
    await expect(tab.getByRole("region")).toHaveCount(1);
    await expect(slide(tab, number)).toBeVisible();
  };
  await at(1);
  expect(await tab.evaluate("[window.origin, String(window.opener), document.referrer, document.title]")).toEqual(["null", "null", "", "Talk"]);
  for (const [key, number] of [["ArrowRight", 2], ["Space", 3], ["ArrowRight", 3], ["ArrowLeft", 2], ["Home", 1], ["ArrowLeft", 1], ["End", 3], ["PageUp", 2], ["PageDown", 3]] as const) {
    await tab.keyboard.press(key);
    await at(number);
  }
  const [width, height] = await tab.evaluate("[innerWidth, innerHeight]") as [number, number];
  await tab.mouse.click(width * 0.25, height / 2);
  await at(2);
  // A link leads nowhere here: a tap on it is a tap like any other.
  await expect(tab.getByText("the plan")).toBeVisible();
  await expect(tab.getByRole("link")).toHaveCount(0);
  await tab.mouse.click(width * 0.75, height / 2);
  await at(3);
  await expect(tab.getByText("Thank the pilots.")).toBeHidden();
  await tab.keyboard.press("n");
  await expect(tab.getByText("Thank the pilots.")).toBeVisible();
  // Reading the notes does not go on.
  await tab.getByText("Thank the pilots.").click();
  await at(3);
  await tab.keyboard.press("ArrowLeft");
  await expect(tab.getByText("This slide has no notes.")).toBeVisible();
  for (const [wide, high] of [[1280, 800], [390, 800]] as const) {
    await tab.setViewportSize({ width: wide, height: high });
    for (const notes of ["notes", "plain"]) {
      expect(await ratio(tab.locator(".slide:not([hidden]) .slide-box"))).toBeCloseTo(16 / 9, 1);
      expect(await tab.evaluate("document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight")).toBe(true);
      await picture(tab, `present-${wide}-${notes}`);
      await tab.keyboard.press("n");
    }
    await tab.keyboard.press("Home");
    await picture(tab, `present-${wide}-cover`);
    await tab.keyboard.press("ArrowRight");
  }
  expect(await tab.title()).toBe("Talk");
  expect(problems).toEqual([]);
});

test("a presentation shows the version that is open, and what was typed a moment ago", async ({ admin: page, server }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await show(page, server, "slides", "# First\n---\n# Second");
  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "Text of Talk" }).locator(".cm-line", { hasText: "# Second" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" thoughts");
  const typed = await present(page, server);
  await typed.tab.keyboard.press("End");
  await expect(typed.tab.getByRole("heading", { name: "Second thoughts" })).toBeVisible();
  await picture(typed.tab, "present-1280-dark");
  await typed.tab.close();

  await panel(page).getByRole("button", { name: "Done" }).click();
  await panel(page).getByRole("button", { name: "Older version" }).click();
  // By keyboard too: it is the first in the menu.
  await panel(page).getByRole("button", { name: "More for Talk" }).focus();
  await page.keyboard.press("Enter");
  await expect(link(page)).toBeFocused();
  await expect(link(page)).toHaveAttribute("href", /\/panel\//);
  const opened = page.context().waitForEvent("page");
  await page.keyboard.press("Enter");
  const tab = await opened;
  await expect(tab.getByRole("status")).toBeVisible();
  await tab.keyboard.press("End");
  await expect(tab.getByRole("heading", { name: "Second", exact: true })).toBeVisible();
  await expect(link(page)).toHaveCount(0);
});

test("a slide that holds too much gets smaller type, and then scrolls", async ({ admin: page, server }) => {
  const bullets = (count: number) => Array.from({ length: count }, (_, index) => `- Point ${index + 1}`).join("\n");
  await show(page, server, "slides", `# Few\n${bullets(3)}\n---\n# More\n${bullets(16)}\n---\n# Far too many\n${bullets(60)}`);
  const body = (number: number) => slide(frame(page), number).locator(".slide-body");
  await expect(body(3)).toHaveClass(/slide-full/);
  const [few, more, many] = await Promise.all([1, 2, 3].map((number) => body(number).evaluate((element) => ({ size: Number(getComputedStyle(element).getPropertyValue("--fit")), hidden: element.scrollHeight - element.clientHeight, focus: element.tabIndex }))));
  expect(few).toEqual({ size: 1, hidden: 0, focus: -1 });
  expect(more!.size).toBeLessThan(1);
  expect([more!.hidden <= 1, more!.focus]).toEqual([true, -1]);
  expect([many!.hidden > 1, many!.focus]).toEqual([true, 0]);
  await body(2).scrollIntoViewIfNeeded();
  await picture(page, "full");
});

test("a sheet is a table with the results of its formulas, also in an earlier version", async ({ admin: page, server }) => {
  const rows = Array.from({ length: 60 }, (_, index) => `Thing ${index + 1},${index},no,2027-02-01`).join("\n");
  const { client, of, hash } = await show(page, server, "sheet", `${budget}\nShort,1\n${rows}`);
  await client.call("panel.save", { ...of, baseHash: hash, content: "A\n1" });
  await panel(page).getByRole("button", { name: "Older version" }).click();
  const table = frame(page).getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["Item", "Price", "Paid", "Due"]);
  await expect(table.getByRole("row").nth(3)).toHaveText(/^Total1000/);
  await expect(table.getByRole("row").nth(1).getByRole("cell")).toHaveText(["Rent", "950", "yes", "2027-01-01"]);
  await expect(table.getByText("<img src=x onerror=alert(1)>")).toBeVisible();
  await expect(frame(page).locator("img")).toHaveCount(0);
  await expect(frame(page).getByText("Row 5 has 2 cells, the header has 4.")).toBeVisible();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(frame(page).locator(`html[data-theme=${colorScheme}]`)).toBeAttached();
    await expect(table).toBeVisible();
    await picture(page, `sheet-${width}-${colorScheme}`);
    await table.getByRole("row").last().scrollIntoViewIfNeeded();
    await expect(table.getByRole("columnheader").first()).toBeInViewport();
    await picture(page, `sheet-${width}-${colorScheme}-end`);
  }
});

test("only slides are offered for presenting", async ({ admin: page, server }) => {
  await show(page, server, "markdown", "# A");
  await menu(page);
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(link(page)).toHaveCount(0);
});
