import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

const phone = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const bar = (page: Page) => page.getByRole("group", { name: "Comments for the assistant" });
const dialog = (page: Page) => page.locator("dialog[open]").last();
const field = (page: Page) => dialog(page).getByLabel("Comment", { exact: true });
const parts = (page: Page) => page.getByRole("button", { name: /^Comment on this part/ });
const card = (page: Page) => page.getByRole("region", { name: "Carry out this plan?" });
const editor = (page: Page, path: string) => page.getByRole("textbox", { name: `Text of ${path}`, exact: true });
const commentButton = (page: Page) => panel(page).getByRole("button", { name: "Comment", exact: true });
const notices = (server: TestServer) => server.model.requests.flatMap((request) => request.messages).map((message) => JSON.stringify(message.content)).filter((text) => text.includes("The user commented on"));
const plan = ["# Plan", "", "1. Remove the old table", "2. Move `cart.ts`", "3. Run the tests", "", "```sh", "pnpm test", "```", "", "| File | Change |", "| --- | --- |", "| cart.ts | moved |", ""].join("\n");

async function work(page: Page, server: TestServer, mode: "plan" | "ask", files: Record<string, string> = {}) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const workspace = await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const at = (path: string) => join(services.workspaceManager.folder(space, workspace.id), path);
  for (const [path, text] of Object.entries(files)) writeFileSync(at(path), text);
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  return { ada, id, workspaceId: workspace.id, list: () => ada.call("comments.list", { conversationId: id }), modeNow: async () => (await ada.call("conversations.open", { id })).conversation.mode };
}
async function look(page: Page, name: string): Promise<void> {
  for (const size of [desk, phone]) {
    await page.setViewportSize(size);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      if (name === "plan") await page.locator("#conversation").evaluate((element) => { element.scrollTop = 0; });
      await fits(page);
      await page.screenshot({ path: `test-results/comments-on-${name}-${size.width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(desk);
}

test("a part of a plan is commented on, and the assistant goes on planning", async ({ admin: page, server, script }) => {
  script(() => ({ text: plan }));
  const { list, modeNow } = await work(page, server, "plan");
  await send(page, "plan it");
  await expect(card(page)).toContainText("Choose how much to approve along the way. To change the plan, comment on a part of it or write a message.");
  await expect(parts(page)).toHaveCount(4);
  await look(page, "plan");
  await parts(page).nth(1).press("Enter");
  await expect(dialog(page)).toContainText("The plan, lines 3 to 5");
  await field(page).fill("Keep the table until the export works.");
  await look(page, "plan-box");
  await dialog(page).getByRole("button", { name: "Add comment" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(parts(page).nth(1)).toBeFocused();
  const event = await page.locator(".step[data-event]").last().getAttribute("data-event");
  expect((await list()).map(({ target }) => target)).toMatchObject([{ kind: "plan", from: 3, to: 5, eventId: event }]);

  script(() => ({ text: "A better plan." }));
  await bar(page).getByRole("button", { name: "Send 1 comment" }).click();
  await expect(page.getByRole("article").getByText("A better plan.")).toBeVisible();
  const [told] = notices(server);
  expect(told).toContain("1. Your plan, lines 3 to 5\\n<source name=\\\"plan\\\">\\n3  1. Remove the old table\\n4  2. Move `cart.ts`\\n5  3. Run the tests\\n</source>\\nComment: Keep the table until the export works.");
  expect(await modeNow()).toBe("plan");
  // Only the newest plan can still be changed.
  await expect(card(page)).toBeVisible();
  await expect(parts(page)).toHaveCount(1);
});

test("only a plan has parts to comment on", async ({ admin: page, server, script }) => {
  script(() => ({ text: plan }));
  const { ada, id } = await work(page, server, "plan");
  await send(page, "plan it");
  await expect(parts(page)).toHaveCount(4);
  await wideLetters(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
  await ada.call("conversations.update", { id, mode: "ask" });
  await expect(parts(page)).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  await send(page, "tell me");
  await expect(page.getByRole("article").getByText("Remove the old table")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Answer again", exact: true })).toHaveCount(2);
  await expect(parts(page)).toHaveCount(0);
});

test("lines of a file are commented on, once the file is saved", async ({ admin: page, server, script }) => {
  const { list } = await work(page, server, "ask", { "cart.ts": "one();\ntwo();\nthree();\nfour();\n" });
  await page.getByRole("button", { name: "Workspace files" }).click();
  await panel(page).getByRole("button", { name: /cart\.ts/ }).first().click();
  const text = editor(page, "cart.ts");
  await expect(text).toContainText("two();");
  await expect(commentButton(page)).toHaveAttribute("title", "Select the lines first, or choose a line number.");

  // With the keyboard: the lines are selected in the text, and the button is reached from there.
  await text.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(commentButton(page)).not.toHaveAttribute("aria-disabled");
  await look(page, "file");
  await commentButton(page).press("Enter");
  await expect(dialog(page)).toContainText("cart.ts, lines 2 to 3");
  await field(page).fill("Swap these.");
  await dialog(page).getByRole("button", { name: "Add comment" }).click();
  await expect(dialog(page)).toHaveCount(0);

  // With the mouse: a line number, or several.
  const number = (line: number) => panel(page).locator(".cm-lineNumbers .cm-gutterElement").getByText(String(line), { exact: true });
  await number(4).click();
  await expect(dialog(page)).toContainText("cart.ts, line 4");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");
  const [first, last] = [await number(3).boundingBox(), await number(1).boundingBox()];
  if (!first || !last) throw new Error("not drawn");
  await page.mouse.move(first.x + 5, first.y + 5);
  await page.mouse.down();
  await page.mouse.move(last.x + 5, last.y + 5, { steps: 4 });
  await page.mouse.up();
  await expect(dialog(page)).toContainText("cart.ts, lines 1 to 3");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  // The server would not find lines that only this page knows.
  await text.click();
  await page.keyboard.type("x");
  await page.keyboard.press("ControlOrMeta+a");
  await expect(commentButton(page)).toHaveAttribute("title", "Save the file first.");
  await expect(commentButton(page)).toHaveAttribute("aria-disabled", "true");
  await number(2).click();
  await expect(page.locator(".toast").getByText("Save the file first.")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel(page).getByText("Edited", { exact: true })).toHaveCount(0);
  await number(2).click();
  await expect(dialog(page)).toContainText("cart.ts, line 2");
  await page.keyboard.press("Escape");

  expect((await list()).map(({ target }) => target)).toMatchObject([{ kind: "file", path: "cart.ts", side: "new", from: 2, to: 3, quote: "two();\nthree();" }]);
  script(() => ({ text: "Swapped." }));
  await bar(page).getByRole("button", { name: "Send 1 comment" }).click();
  await expect(page.getByRole("article").getByText("Swapped.")).toBeVisible();
  expect(notices(server)[0]).toContain("Comment: Swap these.");
});

test("the plain text field has the button too, and without a conversation there is none", async ({ admin: page, server }) => {
  const { workspaceId } = await work(page, server, "ask", { "a.txt": "one\ntwo\nthree\n" });
  await page.evaluate(() => localStorage.setItem("newharness.plain-editor", "yes"));
  await page.reload();
  await page.getByRole("button", { name: "Workspace files" }).click();
  await panel(page).getByRole("button", { name: /a\.txt/ }).first().click();
  await editor(page, "a.txt").evaluate((area: HTMLTextAreaElement) => { area.focus(); area.setSelectionRange(5, 6); });
  await commentButton(page).click();
  await expect(dialog(page)).toContainText("a.txt, line 2");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await page.goto(`http://localhost:${server.port}/#/workspaces/${workspaceId}`);
  await expect(page.getByRole("heading", { name: "Shop", level: 1 })).toBeVisible();
  if ((await editor(page, "a.txt").count()) === 0) await page.locator("button.file-entry", { hasText: "a.txt" }).click();
  await expect(editor(page, "a.txt")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Comment", exact: true })).toHaveCount(0);
});

test.describe("by touch", () => {
  test.use({ viewport: phone, hasTouch: true });
  test("a tap on a line number of a file opens the box", async ({ admin: page, server }) => {
    await work(page, server, "ask", { "a.txt": "one\ntwo\n" });
    await page.getByRole("button", { name: "Workspace files" }).click();
    await panel(page).getByRole("button", { name: /a\.txt/ }).first().click();
    await panel(page).locator(".cm-lineNumbers .cm-gutterElement").getByText("2", { exact: true }).tap();
    await expect(dialog(page)).toContainText("a.txt, line 2");
    await expect(field(page)).toBeFocused();
    await field(page).fill("Three.");
    await dialog(page).getByRole("button", { name: "Add comment" }).click();
    await expect(panel(page).getByText("Comment added. It waits above the message box.")).toBeVisible();
  });
});
