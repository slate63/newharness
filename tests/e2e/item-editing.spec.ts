import type { Page } from "@playwright/test";
import type { Script } from "../fixtures/fake-model.ts";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const plan = "# Trip\n\nThe budget is 900 euros.\n\nWe leave on Monday.\n\nThe hotel is by the sea.";
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const editor = (page: Page) => panel(page).getByRole("textbox", { name: "Text of Plan" });
const line = (page: Page, text: string) => editor(page).locator(".cm-line", { hasText: text });
/** The frame that is seen, not the one that is being drawn behind it. */
const result = (page: Page) => page.frameLocator("iframe.item-frame:not(.item-frame-next)");
const saved = (page: Page) => expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
const edit = async (page: Page) => { await panel(page).getByRole("button", { name: "Edit", exact: true }).click(); await expect(editor(page)).toBeVisible(); };
/** Types at the end of the line that holds this text. */
const typeAfter = async (page: Page, text: string, typed: string) => { await line(page, text).click(); await page.keyboard.press("End"); await page.keyboard.type(typed); };
const drafts = (page: Page) => page.evaluate("Object.keys(sessionStorage).filter((key) => key.startsWith('item-draft:')).length");
const choose = async (page: Page, entry: string) => { await panel(page).getByRole("button", { name: /^More for / }).click(); await page.getByRole(entry === "Plain text field" ? "menuitemradio" : "menuitem", { name: entry }).click(); };

async function makePlan(page: Page, script: (script: Script) => void, content = plan, type = "markdown"): Promise<void> {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type, title: "Plan", content } }] }));
  await send(page, "make a plan");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
}
/** Ada, by a client of its own, to look at the server and to change things there. */
async function ada(server: TestServer, page: Page) {
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const conversationId = /#\/c\/([^/]+)/.exec(page.url())![1]!;
  const item = async () => (await client.call("panel.list", { conversationId }))[0]!;
  const { id } = await item();
  return { client, conversationId, id, item, text: async () => (await client.call("panel.content", { conversationId, id })).content };
}
/** From the next load on the page's connection can be cut and joined again. */
async function cuttable(page: Page) {
  const open = new Set<{ close: () => unknown }>();
  let isCut = false;
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    if (isCut) return void socket.close();
    open.add(socket);
    socket.connectToServer();
  });
  await page.reload();
  await expect(box(page)).toBeVisible();
  return { cut() { isCut = true; for (const socket of open) void socket.close(); open.clear(); }, join() { isCut = false; } };
}
const openPlan = async (page: Page) => { await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click(); await expect(panel(page)).toBeVisible(); };
/** Leaves Ada no room, and gives what makes room again. */
async function fill(client: TestClient): Promise<() => Promise<void>> {
  const { limits } = await client.call("server.settings", {});
  const { id: conversationId } = await client.call("conversations.create", { kind: "chat" });
  await client.call("panel.create", { conversationId, type: "code", title: "Large", content: "x".repeat(1_000_000) });
  const set = async (personBytes: number) => { await client.confirmed("server.updateSettings", { limits: { ...limits, personBytes } }); };
  await set(1_000_000);
  return () => set(limits.personBytes);
}

test("what is typed is saved by itself, drawn beside it, and there after a reload", async ({ admin: page, script }) => {
  await page.setViewportSize({ width: 1900, height: 900 });
  await makePlan(page, script);
  await page.getByRole("separator", { name: "Width of the side panel" }).focus();
  await page.keyboard.press("Home");
  await edit(page);
  await expect(panel(page).getByRole("radio", { name: "Result" })).toHaveCount(0);
  await expect(result(page).getByText("We leave on Monday.")).toBeVisible();
  await typeAfter(page, "budget", " Per person.");
  await saved(page);
  await expect(result(page).getByText("The budget is 900 euros. Per person.")).toBeVisible();
  await expect(panel(page).getByText("2 of 2")).toBeVisible();
  expect(await drafts(page)).toBe(0);
  // Closing it saves at once.
  await page.keyboard.type(" Really.");
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  await openPlan(page);
  await expect(result(page).getByText("Per person. Really.")).toBeVisible();
  await page.reload();
  await openPlan(page);
  await expect(result(page).getByText("Per person. Really.")).toBeVisible();
  // It is still the same version, because the person only went on with it.
  await expect(panel(page).getByText("2 of 2")).toBeVisible();
});

test("two windows that type in different paragraphs at once lose no character", async ({ admin: page, script, server, context }) => {
  await makePlan(page, script);
  const other = await context.newPage();
  await other.goto(page.url());
  await openPlan(other);
  await edit(page);
  await edit(other);
  const [mine, theirs] = ["the quick brown fox jumps over the lazy dog ".repeat(3), "0123456789 ".repeat(12)];
  await line(page, "budget").click();
  await page.keyboard.press("End");
  await line(other, "hotel").click();
  await other.keyboard.press("End");
  await Promise.all([page.keyboard.type(mine, { delay: 35 }), other.keyboard.type(theirs, { delay: 35 })]);
  const whole = plan.replace("900 euros.", `900 euros.${mine}`).replace("the sea.", `the sea.${theirs}`);
  const { client, text } = await ada(server, page);
  await expect.poll(text).toBe(whole);
  for (const each of [page, other]) { await expect(line(each, "budget")).toContainText(mine.trim()); await expect(line(each, "hotel")).toContainText(theirs.trim()); await saved(each); }
  await expect(page.getByText("look at line")).toHaveCount(0);
  client.close();
});

test("a change by the assistant comes into the open editor, and at the same place both texts stay", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  await edit(page);
  const { client, text } = await ada(server, page);
  const change = (content: string, says: string) => script((request) => (request.messages.at(-1)?.role === "tool" ? { text: says } : { calls: [{ name: "panel", args: { action: "update", title: "Plan", content } }] }));
  change(plan.replace("Monday", "Tuesday"), "Changed the day.");
  await send(page, "Tuesday is better");
  await expect(line(page, "We leave on Tuesday.")).toBeVisible();
  await typeAfter(page, "budget", " Mine.");
  await saved(page);
  await expect.poll(text).toBe(plan.replace("Monday", "Tuesday").replace("900 euros.", "900 euros. Mine."));
  // Undo takes back what the person wrote and leaves what the assistant did.
  await line(page, "budget").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(line(page, "budget")).toHaveText("The budget is 900 euros.");
  await expect(line(page, "We leave on Tuesday.")).toBeVisible();
  await expect.poll(text).toBe(plan.replace("Monday", "Tuesday"));

  // Both at the same line, within the time in which nothing is saved yet.
  await typeAfter(page, "hotel", " It is cheap.");
  const { conversationId, id, item } = await ada(server, page);
  await client.call("panel.save", { conversationId, id, baseHash: (await item()).versions.at(-1)!.hash, content: plan.replace("Monday", "Tuesday").replace("the sea.", "the lake.") });
  await expect(panel(page).getByText("This was changed in another window at the same place. Both texts are kept; look at line 7.")).toBeVisible();
  await expect(line(page, "by the lake.")).toBeVisible();
  await expect(line(page, "by the sea. It is cheap.")).toBeVisible();
  await expect.poll(text).toContain("The hotel is by the lake.\nThe hotel is by the sea. It is cheap.");
  await panel(page).getByRole("button", { name: "Show the line" }).click();
  await expect(page.getByText("look at line 7")).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  client.close();
});

test("a new item of the assistant does not take the panel from somebody who writes", async ({ admin: page, script }) => {
  await makePlan(page, script);
  await edit(page);
  await typeAfter(page, "budget", " Mine.");
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Made another." } : { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Second", content: "Other" } }] }));
  await send(page, "make another");
  await expect(page.getByRole("article").getByText("Made another.")).toBeVisible();
  await expect(line(page, "budget")).toContainText("Mine.");
});

test("without a connection the text stays, on the page and after a reload", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  const connection = await cuttable(page);
  await openPlan(page);
  await edit(page);
  await typeAfter(page, "budget", " One.");
  await saved(page);
  connection.cut();
  await typeAfter(page, "budget", " Two.");
  await expect(panel(page).getByText("Not saved: no connection. Your text stays here.")).toBeVisible();
  // Closing the panel says so, and the text is saved when the connection is back.
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  const told = page.getByText("Your last changes to “Plan” are not saved: no connection.");
  await expect(told).toBeVisible();
  connection.join();
  await expect(told).toHaveCount(0, { timeout: 25_000 });
  const { client, text, conversationId, id, item } = await ada(server, page);
  expect(await text()).toBe(plan.replace("900 euros.", "900 euros. One. Two."));

  await openPlan(page);
  await edit(page);
  connection.cut();
  await typeAfter(page, "budget", " Three.");
  await expect(panel(page).getByText("Not saved: no connection. Your text stays here.")).toBeVisible();
  // Meanwhile something else changes, so the text from before has to be brought together with it.
  await client.call("panel.save", { conversationId, id, baseHash: (await item()).versions.at(-1)!.hash, content: (await text()).replace("Monday", "Friday") });
  connection.join();
  await page.reload();
  // Nobody has to find the item first.
  const offer = panel(page).getByText("You have unsaved text from before.");
  await expect(offer).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Edit", exact: true })).toHaveAttribute("title", "First choose what happens to your unsaved text.");
  await panel(page).getByRole("button", { name: "Use it" }).click();
  await expect(line(page, "budget")).toHaveText("The budget is 900 euros. One. Two. Three.");
  await expect(line(page, "Friday")).toBeVisible();
  await saved(page);
  expect(await text()).toBe(plan.replace("900 euros.", "900 euros. One. Two. Three.").replace("Monday", "Friday"));
  expect(await drafts(page)).toBe(0);

  connection.cut();
  await typeAfter(page, "budget", " Four.");
  await expect(panel(page).getByText("Not saved: no connection.")).toBeVisible();
  connection.join();
  await page.reload();
  await panel(page).getByRole("button", { name: "Discard it" }).click();
  await expect(offer).toHaveCount(0);
  expect(await drafts(page)).toBe(0);
  await page.reload();
  await openPlan(page);
  await expect(result(page).getByText("One. Two. Three.")).toBeVisible();
  await expect(offer).toHaveCount(0);
  client.close();
});

test("an incognito chat leaves nothing in the browser, and its text is not lost by leaving the panel", async ({ admin: page, script }) => {
  await page.getByRole("switch", { name: "Incognito" }).click();
  await makePlan(page, script);
  await edit(page);
  const kept = () => page.evaluate("JSON.stringify([Object.entries(sessionStorage), Object.entries(localStorage)])");
  await typeAfter(page, "budget", " Secret words.");
  expect(await kept()).not.toContain("Secret");
  expect(await drafts(page)).toBe(0);
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  await openPlan(page);
  await expect(result(page).getByText("Secret words.")).toBeVisible();
  expect(await page.evaluate("sessionStorage.length")).toBe(0);
});

test("with a full storage the reason is shown, and the text waits until there is room", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  const { client, conversationId, text } = await ada(server, page);
  const makeRoom = await fill(client);
  await edit(page);
  await typeAfter(page, "budget", " Too much.");
  const reason = panel(page).getByText(/^Not saved: .*(room|storage|space|limit)/i);
  await expect(reason).toBeVisible();
  await expect(line(page, "budget")).toContainText("Too much.");
  // Leaving the chat says it as well, and leads back to the text.
  await page.evaluate("location.hash = '#/new'");
  const told = page.getByText("Your last changes to “Plan” are not saved:");
  await expect(told).toBeVisible();
  expect(await text()).toBe(plan);
  await page.getByRole("status").getByRole("button", { name: "Open", exact: true }).click();
  await expect(line(page, "budget")).toContainText("Too much.");
  await expect(told).toHaveCount(0);
  // Signing out would lose it, so that asks.
  await page.evaluate("location.hash = '#/settings/general'");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  const question = page.getByRole("dialog", { name: "Sign out and lose text?" });
  await expect(question).toContainText("“Plan”");
  await question.getByRole("button", { name: "Cancel" }).click();
  await makeRoom();
  // With room again it is saved without anybody asking for it.
  await expect.poll(text).toContain("Too much.");
  await expect(told).toHaveCount(0);

  await page.evaluate((id) => { location.hash = `#/c/${id}`; }, conversationId);
  await openPlan(page);
  await edit(page);
  await fill(client);
  await typeAfter(page, "budget", " Again.");
  await expect(reason).toBeVisible();
  expect(await drafts(page)).toBe(1);
  await page.evaluate("location.hash = '#/settings/general'");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await question.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  expect(await drafts(page)).toBe(0);
  client.close();
});

test("a session that ends while somebody writes loses nothing for them, and shows no title to others", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  await edit(page);
  const { client, text } = await ada(server, page);
  const makeRoom = await fill(client);
  await typeAfter(page, "budget", " Kept.");
  await expect(panel(page).getByText(/^Not saved: /)).toBeVisible();
  for (const session of await client.call("account.sessions", {})) if (!session.current) await client.confirmed("account.revokeSession", { id: session.id });
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  await expect(page.getByText("Text that is not saved yet is kept on this page. Sign in again to save it.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Plan");
  await makeRoom();
  await page.getByLabel(/^username/i).fill("ada");
  await page.locator("input[type=password]").fill(client.password);
  await page.keyboard.press("Enter");
  await expect.poll(text).toContain("Kept.");
  await expect(page.getByText("Text that is not saved yet is kept on this page.")).toHaveCount(0);
  await expect.poll(() => drafts(page)).toBe(0);
  client.close();
});

test("an item that is deleted elsewhere can still be copied from the editor", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  await edit(page);
  await typeAfter(page, "budget", " Mine.");
  await saved(page);
  const { client, conversationId, id } = await ada(server, page);
  await page.keyboard.type(" More.");
  await client.call("panel.delete", { conversationId, id });
  await expect(panel(page).getByText("This item was deleted. Copy your text if you need it.")).toBeVisible();
  await expect(line(page, "budget")).toContainText("Mine. More.");
  await editor(page).click();
  await page.keyboard.type("nothing");
  await expect(editor(page)).not.toContainText("nothing");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  await expect(panel(page).getByRole("button", { name: "Copy your text" })).toBeVisible();
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  const told = page.getByRole("status").filter({ hasText: "“Plan” was deleted before your last changes to it were saved." });
  await expect(told).toBeVisible();
  await told.getByRole("button", { name: "Copy your text" }).click();
  await expect(told).toHaveCount(0);
  if (page.context().browser()?.browserType().name() === "chromium") expect(await page.evaluate("navigator.clipboard.readText()")).toContain("900 euros. Mine. More.");
  client.close();
});

test("an item is renamed, copied to another chat and deleted from its menu", async ({ admin: page, script }) => {
  await send(page, "The first chat");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await page.evaluate("location.hash = '#/new'");
  await makePlan(page, script);
  await choose(page, "Rename");
  await page.getByLabel("Name", { exact: true }).fill("  Journey ");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading", { name: "Journey" })).toBeVisible();

  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "Text of Journey" }).locator(".cm-line", { hasText: "budget" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Fresh.");
  await choose(page, "Copy to a chat");
  const dialog = page.getByRole("dialog", { name: "Copy to a chat" });
  await expect(dialog.getByRole("radio", { name: "A new chat" })).toBeChecked();
  await dialog.getByRole("radio").nth(1).check();
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  const first = page.url();
  await page.getByRole("status").filter({ hasText: "Copied to" }).getByRole("button", { name: "Open" }).click();
  await expect(page).not.toHaveURL(first);
  // What was typed just before the copy is in it.
  await expect(result(page).getByText("900 euros. Fresh.")).toBeVisible();

  await choose(page, "Delete");
  await expect(page.getByRole("dialog")).toContainText("Delete “Journey”? This cannot be undone.");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(panel(page)).toHaveCount(0);
  await page.evaluate((to) => { location.hash = new URL(to).hash; }, first);
  await openPlan(page);
  await choose(page, "Delete");
  await expect(page.getByRole("dialog")).toContainText("Delete “Journey” and its 2 versions? This cannot be undone.");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
});

test("an item is kept as a file in a project and in a workspace, with what was typed just before", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  const { client } = await ada(server, page);
  const dialog = page.getByRole("dialog", { name: "Keep Plan" });
  await choose(page, "Keep in…");
  await expect(dialog).toContainText("There is no project and no workspace yet that you can keep files in.");
  await expect(dialog.getByRole("button", { name: "Keep", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // A document that can be Word too is Word first.
  const isChoice = (await client.call("server.info", {})).exports?.includes("docx");
  const project = await client.call("projects.create", { name: "Trips" });
  const { id: workspaceId } = await client.call("workspaces.create", { kind: "scratch", name: "Website" });
  await edit(page);
  await typeAfter(page, "budget", " Fresh.");
  for (const name of ["Plan.md", "Plan (2).md"]) {
    await choose(page, "Keep in…");
    if (isChoice) await dialog.getByLabel("Kind of file").selectOption("Markdown");
    await dialog.getByRole("button", { name: "Keep", exact: true }).click();
    await expect(page.getByText(`Kept as ${name} in Trips.`)).toBeVisible();
  }
  await choose(page, "Keep in…");
  await dialog.getByRole("radio", { name: /A folder of a workspace/ }).check();
  if (isChoice) await dialog.getByLabel("Kind of file").selectOption("Markdown");
  await dialog.getByLabel("Folder", { exact: true }).fill("docs");
  await dialog.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(page.getByText("in Website, docs.")).toBeVisible();
  const { services } = server.core;
  const space = services.spaces.get((await client.call("server.info", {})).user.id);
  expect(services.projects.get(space, project.id).files.map(({ name }) => name).toSorted()).toEqual(["Plan (2).md", "Plan.md"]);
  expect((await client.call("workspaces.file", { id: workspaceId, path: "docs/Plan.md" })).text).toContain("900 euros. Fresh.");
  client.close();
});

test("a file kept from an incognito chat is said to stay", async ({ admin: page, script, server }) => {
  await page.getByRole("switch", { name: "Incognito" }).click();
  await makePlan(page, script);
  const { client } = await ada(server, page);
  await client.call("projects.create", { name: "Trips" });
  await choose(page, "Keep in…");
  await expect(page.getByRole("dialog", { name: "Keep Plan" })).toContainText("This chat is incognito. The file stays when you close the chat.");
  client.close();
});

test("an earlier version is not edited, and a plain text field saves in the same way", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  await edit(page);
  await typeAfter(page, "budget", " Mine.");
  await saved(page);
  await panel(page).getByRole("button", { name: "Older version" }).click();
  await expect(result(page).getByText("The budget is 900 euros.")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Edit", exact: true })).toHaveAttribute("title", "Make this the newest first.");
  await panel(page).getByRole("button", { name: "Newer version" }).click();
  await expect(line(page, "Mine.")).toBeVisible();
  await choose(page, "Plain text field");
  const field = panel(page).locator("textarea");
  await expect(field).toHaveValue(plan.replace("900 euros.", "900 euros. Mine."));
  await field.evaluate((area) => { const { value } = area as unknown as { value: string }; (area as unknown as { setSelectionRange: (from: number, to: number) => void }).setSelectionRange(value.length, value.length); });
  await field.pressSequentially("\nThe end.");
  await saved(page);
  const { client, text } = await ada(server, page);
  expect(await text()).toBe(`${plan.replace("900 euros.", "900 euros. Mine.")}\nThe end.`);
  client.close();
  await page.reload();
  await openPlan(page);
  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field).toBeVisible();
});

test("a text that is too long for the editor says so, and one with as many bytes but fewer characters does not", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  const { client, conversationId } = await ada(server, page);
  const button = panel(page).getByRole("button", { name: "Edit", exact: true });
  await client.call("panel.create", { conversationId, type: "code", title: "Bytes", content: `${"é".repeat(99)}\n`.repeat(6000) });
  await expect(panel(page).getByRole("heading", { name: "Bytes" })).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-disabled", "true");
  const { id, versions } = await client.call("panel.create", { conversationId, type: "code", title: "Long", content: `${"x".repeat(99)}\n`.repeat(10_000) });
  await client.call("panel.save", { conversationId, id, baseHash: versions[0]!.hash, changes: [[0, 0, "y"]] });
  await expect(button).toHaveAttribute("title", "Too long to edit here. Download it instead.");
  client.close();
});

test("on a phone one of text and result is shown, and Back saves and closes", async ({ admin: page, script, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await makePlan(page, script);
  await openPlan(page);
  await edit(page);
  await typeAfter(page, "budget", " Mine.");
  await expect(panel(page).locator("iframe")).toHaveCount(0);
  await panel(page).getByRole("radio", { name: "Result" }).check();
  await expect(result(page).getByText("900 euros. Mine.")).toBeVisible();
  await expect(editor(page)).toBeHidden();
  await panel(page).getByRole("radio", { name: "Text" }).check();
  await typeAfter(page, "budget", " Too.");
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  const { client, text } = await ada(server, page);
  await expect.poll(text).toContain("900 euros. Mine. Too.");
  client.close();
});

test("the result stays where it was scrolled to while somebody writes", async ({ admin: page, script }) => {
  await page.setViewportSize({ width: 1900, height: 700 });
  await makePlan(page, script, Array.from({ length: 80 }, (_unused, index) => `Paragraph ${index}.`).join("\n\n"));
  await page.getByRole("separator", { name: "Width of the side panel" }).focus();
  await page.keyboard.press("Home");
  await edit(page);
  await result(page).getByText("Paragraph 60.", { exact: true }).scrollIntoViewIfNeeded();
  await typeAfter(page, "Paragraph 0.", " Changed.");
  await expect(result(page).getByText("Paragraph 0. Changed.")).toBeAttached();
  await expect(result(page).getByText("Paragraph 60.", { exact: true })).toBeInViewport();
});

test("nothing is cut off, in light and dark, on a phone and on a wide screen", async ({ admin: page, script, server }) => {
  await makePlan(page, script);
  const { client } = await ada(server, page);
  const picture = async (name: string) => {
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), `${name} at ${width}`).toBe(true);
      expect(await page.evaluate("[...document.querySelectorAll('.panel .item-bar, .panel .item-editor-bar, dialog[open]')].filter((each) => each.scrollWidth > each.clientWidth + 1).map((each) => each.className)"), `${name} at ${width}`).toEqual([]);
      if (process.env.NH_SCREENSHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `test-results/item-editing/${name}-${width}-${colorScheme}.png`, animations: "disabled" }); }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    // The panel gives back the step it took in the history of a narrow window. On its way there the browser breaks off a reload.
    await expect.poll(() => page.evaluate("history.state?.layers ?? 0")).toBe(0);
  };
  await picture("shown");
  await edit(page);
  await typeAfter(page, "budget", " Mine.");
  await saved(page);
  await picture("editing");
  await panel(page).getByRole("radio", { name: "Result" }).check();
  await expect(result(page).getByText("Mine.")).toBeVisible();
  await picture("result");
  await panel(page).getByRole("radio", { name: "Text" }).check();
  await panel(page).getByRole("button", { name: /^More for / }).click();
  await picture("menu");
  await page.getByRole("menuitem", { name: "Copy to a chat" }).click();
  await picture("copy");
  await page.keyboard.press("Escape");
  await client.call("projects.create", { name: "Trips" });
  await client.call("workspaces.create", { kind: "scratch", name: "Website" });
  await choose(page, "Keep in…");
  await page.getByRole("radio", { name: /A folder of a workspace/ }).check();
  await picture("keep");
  await page.keyboard.press("Escape");
  await fill(client);
  await typeAfter(page, "budget", " Too much.");
  await expect(panel(page).getByText(/^Not saved: /)).toBeVisible();
  await picture("full");
  await page.reload();
  await expect(panel(page).getByText("You have unsaved text from before.")).toBeVisible();
  await picture("offer");
  client.close();
});
