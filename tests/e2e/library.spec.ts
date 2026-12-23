import type { Page } from "@playwright/test";
import { shelfOf } from "../../packages/core/src/items/shelf.ts";
import type { PanelItem } from "../../packages/protocol/src/index.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const spaceOf = ({ core: { services } }: TestServer) => services.spaces.get(services.accounts.users()[0]?.id as string);
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const main = (page: Page) => page.getByRole("main");
const rows = (page: Page) => main(page).getByRole("list", { name: "Library" }).getByRole("listitem");
const row = (page: Page, title: string) => rows(page).filter({ hasText: title });
const open = async (page: Page) => { await page.getByRole("link", { name: "Library", exact: true }).click(); await expect(main(page).getByRole("heading", { name: "Library" })).toBeVisible(); };
const search = (page: Page) => main(page).getByRole("searchbox", { name: "Search the library" });
const choose = async (page: Page, title: string, entry: string) => { await row(page, title).getByRole("button", { name: `More for ${title}` }).click(); await page.getByRole("menuitem", { name: entry }).click(); };
const dialog = (page: Page) => page.locator("dialog[open]");

/** A chat with these items, as a chat of before has them. */
function chatWith(server: TestServer, title: string, items: { title: string; type?: PanelItem["type"]; content: string }[], { projectId = null as string | null, incognito = false } = {}): string {
  const { services } = server.core, space = spaceOf(server);
  const model = services.connections.defaultModel(space.id);
  if (!model) throw new Error("There is no model.");
  const { id } = space.createConversation({ kind: "chat", title, pinned: false, incognito, projectId, workspaceId: null, model, window: "chat", effort: "medium", mode: "ask", instructions: "" });
  for (const { type = "markdown", ...item } of items) services.panel.create(space, id, { type, ...item, language: "" });
  services.engine.announce(space, id);
  return id;
}
const trip = [{ title: "Plan", content: "# Trip\n\nWe leave on Monday by train." }, { title: "Costs", type: "sheet" as const, content: "What,Euros [number]\nTent,120\n" }];
const drawn = (page: Page) => page.frameLocator("iframe.item-frame:not(.item-frame-next)");

test("an item of a chat is found by a word of its text, opened beside the list and changed there", async ({ admin: page, server }) => {
  const id = chatWith(server, "Holiday", trip);
  await open(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, "Plan")).toContainText("Holiday");
  await search(page).fill("train");
  await expect(rows(page)).toHaveCount(1);
  await row(page, "Plan").getByRole("link", { name: "Plan" }).click();
  await expect(drawn(page).getByText("We leave on Monday by train.")).toBeVisible();
  await expect(page).toHaveURL(/#\/library\/[a-z0-9]+$/);
  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(panel(page).getByRole("textbox", { name: "Text of Plan" })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Really.");
  await expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
  // The address leads back to it.
  await page.reload();
  await expect(drawn(page).getByText("We leave on Monday by train. Really.")).toBeVisible();
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  await expect(page).toHaveURL(/#\/library$/);
  await search(page).fill("nothing like this");
  await expect(main(page).getByText("Nothing here matches that.")).toBeVisible();
  await search(page).fill("");
  await choose(page, "Plan", "Open the chat it was made in");
  await expect(page).toHaveURL(new RegExp(`#/c/${id}$`));
  await expect(panel(page)).toHaveCount(0);
});

test("a filter shows one kind, or one project", async ({ admin: page, server }) => {
  const { id } = server.core.services.projects.create(spaceOf(server), "Journey", "");
  chatWith(server, "Holiday", trip);
  chatWith(server, "Work", [{ title: "Report", content: "text" }], { projectId: id });
  await page.reload();
  await open(page);
  await expect(rows(page)).toHaveCount(3);
  await expect(row(page, "Report")).toContainText("Journey");
  await main(page).getByLabel("Kind").selectOption({ label: "Sheet" });
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, "Costs")).toBeVisible();
  await main(page).getByLabel("Kind").selectOption({ label: "All kinds" });
  await main(page).getByLabel("Project").selectOption({ label: "Journey" });
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, "Report")).toBeVisible();
  await main(page).getByLabel("Project").selectOption({ label: "Without a project" });
  await expect(rows(page)).toHaveCount(2);
  await expect(row(page, "Report")).toHaveCount(0);
});

test("an empty library says what it is for, and a new sheet and a new document are written in at once", async ({ admin: page, server }) => {
  await open(page);
  await expect(main(page).getByText("Documents, sheets and pages made in your chats appear here.")).toBeVisible();
  await main(page).getByRole("button", { name: "New sheet" }).click();
  const cell = panel(page).getByRole("grid", { name: "Cells of Untitled sheet" }).locator('[role=gridcell][data-row="0"][data-column="0"]');
  await cell.click();
  await page.keyboard.type("Tent");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(cell).toHaveText("Tent");
  await expect(row(page, "Untitled sheet")).toContainText("In no chat");

  await main(page).getByRole("button", { name: "New document" }).click();
  await expect(panel(page).getByRole("textbox", { name: "Text of Untitled document" })).toBeFocused();
  await page.keyboard.type("Dear Bob");
  await expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  const space = spaceOf(server);
  await expect.poll(() => server.core.services.panel.list(space, shelfOf(space)).map(({ title }) => title).toSorted()).toEqual(["Untitled document", "Untitled sheet"]);
  // There is no chat it could have been made in.
  await row(page, "Untitled sheet").getByRole("button", { name: "More for Untitled sheet" }).click();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Open the chat it was made in" })).toHaveCount(0);
});

test("what is kept from an incognito chat is in the library after that chat has ended", async ({ admin: page, server, script }) => {
  const make = (title: string) => script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "markdown", title, content: "By the sea." } }] }));
  make("Open plan");
  await send(page, "make a plan");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await panel(page).getByRole("button", { name: "More for Open plan" }).click();
  await expect(page.getByRole("menuitem", { name: "Copy to a chat" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Keep in the library" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  const id = chatWith(server, "Secret", [], { incognito: true });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  make("Hidden plan");
  await send(page, "make a plan");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await panel(page).getByRole("button", { name: "More for Hidden plan" }).click();
  await expect(page.getByText("This copy stays after the chat ends.")).toBeVisible();
  await page.getByRole("menuitem", { name: "Keep in the library" }).click();
  await expect(page.getByText("A copy of “Hidden plan” is in the library.")).toBeVisible();
  await page.evaluate(() => { location.hash = "#/new"; });
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("button", { name: "More for Secret" }).click();
  await page.getByRole("menuitem", { name: "Close and forget" }).click();
  await dialog(page).getByRole("button", { name: "Close and forget" }).click();
  await expect(page.getByRole("link", { name: "Secret" })).toHaveCount(0);
  await open(page);
  await expect(rows(page)).toHaveCount(2);
  await row(page, "Hidden plan").getByRole("link").click();
  await expect(drawn(page).getByText("By the sea.")).toBeVisible();
});

test("the menu of a row renames, copies, keeps, downloads and deletes, also what is in no chat", async ({ admin: page, server }) => {
  const { services } = server.core, space = spaceOf(server);
  const { id: projectId } = services.projects.create(space, "Journey", "");
  services.panel.create(space, shelfOf(space), { type: "markdown", title: "Letter", content: "Dear Bob", language: "" }, "user");
  await page.reload();
  await open(page);
  await choose(page, "Letter", "Rename");
  await dialog(page).getByLabel("Name").fill("Answer");
  await page.keyboard.press("Enter");
  await expect(row(page, "Answer")).toBeVisible();

  const downloading = page.waitForEvent("download");
  await row(page, "Answer").getByRole("button", { name: "Download" }).click();
  await page.getByRole("menuitem", { name: "Markdown" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("Answer.md");
  expect(await download.failure()).toBeNull();

  await choose(page, "Answer", "Keep in…");
  const kinds = dialog(page).getByLabel("Kind of file");
  if (await kinds.count()) await kinds.selectOption({ label: "Markdown" });
  await dialog(page).getByRole("button", { name: "Keep", exact: true }).click();
  await expect(page.getByText("Kept as Answer.md in Journey.")).toBeVisible();
  expect(services.projects.get(space, projectId).files.map(({ name }) => name)).toEqual(["Answer.md"]);
  // The file is listed as well, and leads to no chat.
  await expect(row(page, "Answer.md")).toContainText("File");
  const again = page.waitForEvent("download");
  await row(page, "Answer.md").getByRole("button", { name: "Download: Answer.md" }).click();
  expect((await again).suggestedFilename()).toBe("Answer.md");

  await main(page).getByLabel("Kind").selectOption({ label: "Document" });
  await expect(rows(page)).toHaveCount(1);
  await choose(page, "Answer", "Copy to a chat");
  await dialog(page).getByRole("button", { name: "Copy", exact: true }).click();
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/#\/c\//);
  await expect(drawn(page).getByText("Dear Bob")).toBeVisible();

  await open(page);
  await expect(rows(page)).toHaveCount(2);
  await row(page, "In no chat").getByRole("button", { name: "More for Answer" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  expect(services.panel.list(space, shelfOf(space))).toEqual([]);
});

test("an open item stays when its chat is deleted with its items kept", async ({ admin: page, server }) => {
  chatWith(server, "Holiday", trip);
  await open(page);
  await row(page, "Plan").getByRole("link").click();
  await expect(drawn(page).getByText("We leave on Monday by train.")).toBeVisible();
  await page.getByRole("button", { name: "More for Holiday" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("checkbox").check();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(rows(page).filter({ hasText: "In no chat" })).toHaveCount(2);
  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(panel(page).getByRole("textbox", { name: "Text of Plan" })).toBeFocused();
  await page.keyboard.type("Still mine. ");
  await expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
  const space = spaceOf(server), kept = server.core.services.panel.list(space, shelfOf(space)).find(({ title }) => title === "Plan")!;
  await expect.poll(() => server.core.services.panel.content(space, shelfOf(space), kept.id).content).toContain("Still mine.");
});

test("a list of more than one page goes on, and an item of a later page opens by its address", async ({ admin: page, server }) => {
  const id = chatWith(server, "Many", Array.from({ length: 60 }, (_, index) => ({ title: `Note ${index + 1}`, content: "text" })));
  await open(page);
  await expect(rows(page)).toHaveCount(50);
  const oldest = server.core.services.panel.list(spaceOf(server), id).toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0]!;
  await page.goto(`http://localhost:${server.port}/#/library/${oldest.id}`);
  await expect(panel(page).getByRole("heading", { name: oldest.title, exact: true })).toBeVisible();
  await main(page).getByRole("button", { name: "Show more" }).click();
  await expect(rows(page)).toHaveCount(60);
  await expect(main(page).getByRole("button", { name: "Show more" })).toHaveCount(0);
  await page.goto(`http://localhost:${server.port}/#/library/nothing`);
  await expect(main(page).getByText("This item is not in the library. It may have been deleted.")).toBeVisible();
});

test("fits a phone, where one step back closes the item and the next leaves the library", async ({ admin: page, server }) => {
  const { id: projectId } = server.core.services.projects.create(spaceOf(server), "A journey with a rather long name through the north", "");
  chatWith(server, "A conversation whose title goes on and on for longer than any phone is wide", [
    { title: "Averylongtitlewithoutanyspacesthatcannotbebrokenanywhereandgoesonandonandon", content: `${"x".repeat(150)} and more` }, ...trip,
    { title: "Map", type: "svg", content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>" },
  ], { projectId });
  await page.reload();
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 860 });
    await page.emulateMedia({ colorScheme });
    await page.goto(`http://localhost:${server.port}/#/library`);
    await expect(rows(page)).toHaveCount(4);
    const picture = (name: string) => page.screenshot({ path: `test-results/library-pictures/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
    await picture("list");
    for (const each of await rows(page).all()) { const place = await each.boundingBox(); expect(place!.x).toBeGreaterThanOrEqual(0); expect(place!.x + place!.width).toBeLessThanOrEqual(width); }
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('.screen-body').scrollWidth <= document.querySelector('.screen-body').clientWidth")).toBe(true);
    await row(page, "Costs").getByRole("button", { name: "More for Costs" }).click();
    await expect(page.getByRole("menuitem", { name: "Open the chat it was made in" })).toBeInViewport();
    await picture("menu");
    await page.keyboard.press("Escape");
    await row(page, "Costs").getByRole("link").click();
    await expect(panel(page).getByRole("grid")).toBeVisible();
    await picture("open");
    await panel(page).getByRole("button", { name: "Close the side panel" }).click();
    await expect(page).toHaveURL(/#\/library$/);
  }
  await page.setViewportSize({ width: 390, height: 860 });
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(box(page)).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/library`);
  await row(page, "Plan").getByRole("link").click();
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/library$/);
  await page.goBack();
  await expect(box(page)).toBeVisible();
});
