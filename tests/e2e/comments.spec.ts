import type { Page } from "@playwright/test";
import type { LineComment } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

const phone = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const bar = (page: Page) => page.getByRole("group", { name: "Comments for the assistant" });
const dialog = (page: Page) => page.locator("dialog[open]").last();
const field = (page: Page) => dialog(page).getByLabel("Comment", { exact: true });
const line = (page: Page, number: number) => panel(page).getByRole("button", { name: `Comment on line ${number}`, exact: true });
const showChanges = (page: Page) => page.getByRole("button", { name: /^Changes:/ }).click();
const closeChanges = (page: Page) => page.getByRole("button", { name: "Close the side panel" }).click();
const cart = ["export function sum(items, price) {", "  const total = items.length * price;", "  return total;", "}", ""].join("\n");
const notices = (server: TestServer) => server.model.requests.flatMap((request) => request.messages).map((message) => JSON.stringify(message.content)).filter((text) => text.includes("The user commented on"));

/** Agent work in which the assistant has written a file, open in the page. */
async function work(page: Page, server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const workspace = await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits" });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path: "src/cart.ts", content: cart } }] });
  await send(page, "write it");
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  server.model.script = () => ({ text: "I will change that." });
  const target = (over: Partial<LineComment["target"]> = {}): LineComment["target"] => ({ kind: "change", path: "src/cart.ts", side: "new", from: 2, to: 2, quote: "  const total = items.length * price;", hash: "", ...over });
  return { ada, id, save: (text: string, over?: Partial<LineComment["target"]>) => ada.call("comments.save", { conversationId: id, target: target(over), text }), list: () => ada.call("comments.list", { conversationId: id }) };
}
async function look(page: Page, name: string): Promise<void> {
  const { width } = page.viewportSize() ?? desk;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250);
    await fits(page);
    await page.screenshot({ path: `test-results/comments-${name}-${width}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

for (const size of [phone, desk]) {
  const isPhone = size === phone;
  test.describe(`at ${size.width} pixels`, () => {
    test.use({ viewport: size, hasTouch: isPhone });
    test("a tap on a line number opens the box, and the comment waits until it is sent", async ({ admin: page, server }) => {
      await work(page, server);
      await showChanges(page);
      await look(page, "changes");
      await (isPhone ? line(page, 2).tap() : line(page, 2).click());
      await expect(dialog(page)).toContainText("src/cart.ts, line 2");
      await expect(field(page)).toBeFocused();
      await field(page).fill("Uses the count, not the quantity.");
      await look(page, "box");
      await dialog(page).getByRole("button", { name: "Add comment" }).click();
      await expect(dialog(page)).toHaveCount(0);
      if (isPhone) await expect(panel(page).getByText("Comment added. It waits above the message box.")).toBeVisible();
      await closeChanges(page);
      await expect(bar(page)).toContainText("1 comment");
      await page.reload();
      await expect(bar(page)).toContainText("1 comment");
      await look(page, "bar");
      await bar(page).getByRole("button", { name: "Send 1 comment" }).click();
      await expect(page.getByRole("article").getByText("I will change that.")).toBeVisible();
      await expect(page.getByRole("article").getByText("Please act on my comments.")).toBeVisible();
      await expect(bar(page)).toHaveCount(0);
      const [told] = notices(server);
      expect(told).toContain("1. src/cart.ts, line 2\\n<source name=\\\"src/cart.ts\\\">\\n2    const total = items.length * price;\\n</source>\\nComment: Uses the count, not the quantity.");

      // In the conversation it has words, and its text is folded.
      const note = page.locator("details.quiet-note", { hasText: "1 comment" });
      await expect(note.locator("pre")).toBeHidden();
      await note.locator("summary").click();
      await expect(note.locator("pre")).toContainText("Uses the count, not the quantity.");
      await expect(page.getByText("comments:1")).toHaveCount(0);
      await look(page, "sent");

      await page.getByRole("button", { name: "Edit message" }).last().click();
      await expect(page.getByText("The comment that went with this message is not sent again.")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Go back to before this message" }).last().click();
      await expect(dialog(page)).toContainText("The comment that went with this message is not brought back.");
    });
  });
}

test("the keyboard alone chooses several lines, writes, adds and sends", async ({ admin: page, server, browserName }) => {
  // Safari leads to buttons only so, unless its settings say otherwise.
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const { list } = await work(page, server);
  await page.getByRole("button", { name: /^Changes:/ }).press("Enter");
  await expect(line(page, 1)).toBeVisible();
  await panel(page).getByRole("region", { name: /^Changes in/ }).focus();
  await page.keyboard.press(tab);
  await expect(line(page, 1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(line(page, 3)).toBeFocused();
  await expect(panel(page).locator(".line-picked")).toHaveCount(2);
  // One stop for all the numbers.
  await expect(panel(page).locator("[data-line][tabindex='0']")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText("src/cart.ts, lines 2 to 3");
  await page.keyboard.type("Simplify.");
  await page.keyboard.press(tab);
  await page.keyboard.press(tab);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(line(page, 3)).toBeFocused();
  expect((await list()).map(({ target }) => target)).toMatchObject([{ path: "src/cart.ts", side: "new", from: 2, to: 3, quote: "  const total = items.length * price;\n  return total;" }]);
  await bar(page).getByRole("button", { name: "Send 1 comment" }).press("Enter");
  await expect(page.getByRole("article").getByText("I will change that.")).toBeVisible();
  await expect(box(page)).toBeFocused();
  expect(notices(server)).toHaveLength(1);
});

test("a drag chooses lines, also when it slips off the numbers", async ({ admin: page, server }) => {
  await work(page, server);
  await showChanges(page);
  const at = async (number: number) => { const place = await line(page, number).boundingBox(); if (!place) throw new Error("not drawn"); return { x: place.x + place.width / 2, y: place.y + place.height / 2 }; };
  const [first, last] = [await at(4), await at(2)];
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(last.x + 150, last.y, { steps: 5 });
  await expect(panel(page).locator(".line-picked")).toHaveCount(3);
  await page.mouse.up();
  await expect(dialog(page)).toContainText("src/cart.ts, lines 2 to 4");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  // The next click is one of its own.
  await line(page, 1).click();
  await expect(dialog(page)).toContainText("src/cart.ts, line 1");
});

test.describe("by touch", () => {
  test.use({ viewport: phone, hasTouch: true });
  test("a finger drawn over the numbers chooses lines, and only that opens the box", async ({ admin: page, server, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium lets a test move a finger.");
    await work(page, server);
    await showChanges(page);
    const finger = await page.context().newCDPSession(page);
    const [from, to] = [await line(page, 1).boundingBox(), await line(page, 3).boundingBox()];
    if (!from || !to) throw new Error("not drawn");
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) => finger.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: from.x + 40, y }] });
    await touch("touchStart", from.y + 10);
    for (let y = from.y + 10; y < to.y + 10; y += 8) await touch("touchMove", y);
    await touch("touchMove", to.y + 10);
    await expect(panel(page).locator(".line-picked")).toHaveCount(3);
    await expect(dialog(page)).toHaveCount(0);
    await touch("touchEnd");
    await expect(dialog(page)).toContainText("src/cart.ts, lines 1 to 3");
    await expect(field(page)).toBeFocused();
  });
});

test("those that wait can be read, changed and deleted, and all are discarded only after a question", async ({ admin: page, server }) => {
  const { save, list, ada, id } = await work(page, server);
  for (const [text, over] of [["First.", {}], ["Second.", { side: "old", from: 7, to: 8, quote: "a\nb" }], ["Third.", { path: "src/other.ts" }]] as const) await save(text, over);
  await expect(bar(page)).toContainText("3 comments");
  await page.setViewportSize(phone);
  await bar(page).getByRole("button", { name: "Show" }).click();
  await expect(dialog(page)).toContainText("src/cart.ts, removed lines 7 to 8");
  await look(page, "list");
  await dialog(page).getByRole("button", { name: "Edit: src/cart.ts, line 2" }).click();
  await field(page).fill("First, but better.");
  // Back closes the box on a phone, and asks before what was written is lost.
  await page.goBack();
  await expect(dialog(page)).toContainText("Close without saving?");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page).getByRole("button", { name: "Save comment" }).click();
  await expect(dialog(page)).toContainText("First, but better.");
  await dialog(page).getByRole("button", { name: "Delete: src/other.ts, line 2" }).click();
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(dialog(page).getByRole("heading", { name: "2 comments" })).toBeVisible();

  // Changed on another device while the box is open here.
  await dialog(page).getByRole("button", { name: "Edit: src/cart.ts, line 2" }).click();
  await field(page).fill("Mine.");
  const [first] = await list();
  if (!first) throw new Error("There is no comment.");
  await ada.call("comments.save", { conversationId: id, id: first.id, version: first.version, target: first.target, text: "Theirs." });
  await dialog(page).getByRole("button", { name: "Save comment" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("This comment was changed on another device.");
  await expect(field(page)).toHaveValue("Mine.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toContainText("Theirs.");
  await dialog(page).getByRole("button", { name: "Close" }).click();

  await bar(page).getByRole("button", { name: "Discard" }).click();
  await expect(dialog(page)).toContainText("Discard 2 comments?");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  expect(await list()).toHaveLength(2);
  await bar(page).getByRole("button", { name: "Discard" }).click();
  await dialog(page).getByRole("button", { name: "Discard" }).click();
  await expect(bar(page)).toHaveCount(0);
  expect(await list()).toEqual([]);
});

test("text that is too long is not sent, and what is written goes along", async ({ admin: page, server }) => {
  const { save } = await work(page, server);
  await showChanges(page);
  await line(page, 2).click();
  await field(page).fill("x".repeat(2001));
  await expect(dialog(page)).toContainText("A comment can have 2,000 characters. This one has 2,001.");
  await expect(dialog(page).getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-disabled", "true");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await save("Look.");
  await expect(bar(page)).toContainText("1 comment");
  await send(page, "And be quick.");
  await expect(page.getByRole("article").getByText("And be quick.")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => notices(server).length).toBe(1);
});

test("the box closes when the conversation is deleted on another device", async ({ admin: page, server }) => {
  const { ada, id } = await work(page, server);
  await showChanges(page);
  await line(page, 2).click();
  await expect(field(page)).toBeFocused();
  await ada.call("conversations.delete", { id });
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("This conversation was deleted.")).toBeVisible();
});

test("on a narrow phone with wide letters everything has its place", async ({ admin: page, server }) => {
  const { save } = await work(page, server);
  for (const text of ["One.", "Two."]) await save(text, { path: "a-folder-with-a-long-name/and-another-one-in-it/minutes-of-the-meeting.md" });
  await wideLetters(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(bar(page)).toContainText("2 comments");
  await look(page, "narrow-bar");
  await bar(page).getByRole("button", { name: "Show" }).click();
  await look(page, "narrow-list");
});
