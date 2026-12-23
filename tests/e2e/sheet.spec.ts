import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const list = "What,Pieces [number],Until [date],Packed [yes/no],State [open|done]\nTent,1,2026-12-30,no,open\nSocks,6,2026-12-24,,open\nBread,=B3*2,,yes,done\n";
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const grid = (page: Page) => panel(page).getByRole("grid", { name: "Cells of Packing" });
/** A cell by its column and the number of its row, as formulas count them. */
const cell = (page: Page, column: number, row: number): Locator => grid(page).locator(`[role=gridcell][data-row="${row - 2}"][data-column="${column}"]`);
const field = (page: Page) => grid(page).locator(".sheet-field");
const firstCells = (page: Page) => grid(page).locator('[role=gridcell][data-column="0"]').allTextContents();
const saved = (page: Page) => expect(panel(page).getByText("Saved", { exact: true })).toBeVisible();
const menu = async (page: Page, button: RegExp, entry: string) => { await panel(page).getByRole("button", { name: button }).click(); await page.getByRole("menuitem", { name: entry, exact: true }).click(); };

/** Ada, by a client of its own, to put the sheet there, to look at the server and to change things there. */
async function ada(server: TestServer, page: Page, content = list) {
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const conversationId = /#\/c\/([^/]+)/.exec(page.url())![1]!;
  const { id } = await client.call("panel.create", { conversationId, type: "sheet", title: "Packing", content });
  const item = async () => (await client.call("panel.list", { conversationId })).find((each) => each.id === id)!;
  return {
    client, conversationId, id, item, text: async () => (await client.call("panel.content", { conversationId, id })).content,
    save: async (next: string) => client.call("panel.save", { conversationId, id, baseHash: (await item()).versions.at(-1)!.hash, content: next }),
  };
}
/** A chat with a sheet beside it. The person puts it there, as "Copy to a chat" does. */
async function begin(page: Page, server: TestServer, content = list) {
  await send(page, "Hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const made = await ada(server, page, content);
  if (page.viewportSize()!.width <= 800) await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();
  await expect(panel(page).getByRole("heading", { name: "Packing" })).toBeVisible();
  return made;
}
/** The changes the page sends from its next load on. */
function sent(page: Page): [number, number, string][][] {
  const all: [number, number, string][][] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const message = JSON.parse(String(payload)) as { method?: string; params?: { changes?: [number, number, string][] } };
    if (message.method === "panel.save" && message.params?.changes) all.push(message.params.changes);
  }));
  return all;
}
const reload = async (page: Page) => { await page.reload(); await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click(); await expect(grid(page)).toBeVisible(); };

test("a tick is one small change, and is there after a reload", async ({ admin: page, server }) => {
  const { client, text } = await begin(page, server);
  const changes = sent(page);
  await reload(page);
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "4");
  await expect(grid(page)).toHaveAttribute("aria-colcount", "5");
  // Formulas show their result.
  await expect(cell(page, 1, 4)).toHaveText("12");
  await grid(page).getByRole("checkbox", { name: "Packed, row 2" }).check();
  await expect.poll(text).toBe(list.replace("30,no", "30,yes"));
  await saved(page);
  expect(changes).toHaveLength(1);
  expect(changes[0]).toHaveLength(1);
  const [from, to, insert] = changes[0]![0]!;
  expect(to - from + insert.length).toBeLessThanOrEqual(5);
  // The space bar does the same.
  await page.keyboard.press("ArrowDown");
  await expect(grid(page).getByRole("checkbox", { name: "Packed, row 3" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect.poll(text).toContain("Socks,6,2026-12-24,yes,open");
  await reload(page);
  await expect(grid(page).getByRole("checkbox", { name: "Packed, row 2" })).toBeChecked();
  await expect(grid(page).getByRole("checkbox", { name: "Packed, row 3" })).toBeChecked();
  client.close();
});

test("Enter goes down, Tab right, and Escape leaves the cell as it was", async ({ admin: page, server }) => {
  const { client, text } = await begin(page, server);
  await cell(page, 0, 2).click();
  await expect(cell(page, 0, 2)).toBeFocused();
  await page.keyboard.type("Big tent, blue");
  await page.keyboard.press("Enter");
  await expect(cell(page, 0, 3)).toBeFocused();
  await expect(cell(page, 0, 2)).toHaveText("Big tent, blue");
  await page.keyboard.type("Wool");
  await page.keyboard.press("Tab");
  await expect(cell(page, 1, 3)).toBeFocused();
  await page.keyboard.type("8");
  await page.keyboard.press("Escape");
  await expect(cell(page, 1, 3)).toBeFocused();
  await expect(cell(page, 1, 3)).toHaveText("6");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.type("7.5");
  await page.keyboard.press("Enter");
  // What is reckoned from it follows, and the cell that is written in shows the formula.
  await expect(cell(page, 1, 4)).toHaveText("15");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("=B3*2");
  await field(page).fill("=SUM(B2:B3)");
  await page.keyboard.press("Enter");
  await expect(cell(page, 1, 4)).toHaveText("8.5");
  await expect.poll(text).toBe(list.replace("Tent", '"Big tent, blue"').replace("Socks,6", "Wool,7.5").replace("=B3*2", "=SUM(B2:B3)"));
  await cell(page, 0, 4).click();
  await page.keyboard.press("Delete");
  await expect(cell(page, 0, 4)).toHaveText("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cell(page, 0, 4)).toHaveText("Bread");
  // A new line stays in its cell.
  await page.keyboard.press("F2");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Rolls");
  await cell(page, 0, 3).click();
  await expect.poll(text).toContain('"Bread\nRolls"');
  client.close();
});

test("dates and choices have fields of their own, and what does not fit is named", async ({ admin: page, server }) => {
  const { client, text } = await begin(page, server);
  await cell(page, 2, 2).click();
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveAttribute("type", "date");
  await field(page).fill("2027-01-02");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, 2)).toHaveText("2027-01-02");
  await cell(page, 4, 2).click();
  await page.keyboard.press("Enter");
  await field(page).selectOption("done");
  await page.keyboard.press("Enter");
  await expect(cell(page, 4, 2)).toHaveText("done");
  await expect.poll(text).toContain("Tent,1,2027-01-02,no,done");
  await cell(page, 1, 2).click();
  await page.keyboard.type("many");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText('1 value in "Pieces" is not a number such as 1234.5. It is in row 2.')).toBeVisible();
  await expect(cell(page, 1, 2)).toHaveText("many");
  await panel(page).getByRole("button", { name: "Edit as text" }).click();
  await expect(panel(page).getByRole("textbox", { name: "Text of Packing" })).toContainText("Tent,many");
  await panel(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(cell(page, 1, 2)).toHaveText("many");
  client.close();
});

test("sorting changes what is shown and not the text, and writing goes to the right row", async ({ admin: page, server }) => {
  const { client, text, item } = await begin(page, server);
  const name = grid(page).getByRole("columnheader").nth(1);
  await name.getByRole("button").click();
  await expect(name).toHaveAttribute("aria-sort", "ascending");
  await expect(panel(page).getByText("Sorted by Pieces. The sheet itself keeps its order.")).toBeVisible();
  expect(await firstCells(page)).toEqual(["Tent", "Socks", "Bread"]);
  await name.getByRole("button").click();
  expect(await firstCells(page)).toEqual(["Bread", "Socks", "Tent"]);
  expect(await text()).toBe(list);
  expect((await item()).versions).toHaveLength(1);
  await cell(page, 0, 4).click();
  await page.keyboard.type("Rolls");
  await page.keyboard.press("Enter");
  await expect(cell(page, 0, 3)).toBeFocused();
  await expect.poll(text).toBe(list.replace("Bread", "Rolls"));
  await panel(page).getByRole("button", { name: "Original order" }).click();
  expect(await firstCells(page)).toEqual(["Tent", "Socks", "Rolls"]);
  client.close();
});

test("a cell is only ever text", async ({ admin: page, server }) => {
  const evil = "<img src=x onerror=alert(1)>";
  const { client } = await begin(page, server, `${evil},B [number]\n${evil},"=""${evil}"""\n# ${evil}\nC\n${evil}\n`);
  let alerts = 0;
  page.on("dialog", (dialog) => { alerts++; void dialog.dismiss(); });
  await expect(cell(page, 0, 2)).toHaveText(evil);
  await expect(cell(page, 1, 2)).toHaveText(evil);
  await expect(grid(page).getByRole("columnheader").first()).toContainText(evil);
  await cell(page, 0, 2).dblclick();
  await expect(field(page)).toHaveValue(evil);
  await page.keyboard.press("Escape");
  await panel(page).getByRole("group", { name: "Sheets" }).getByRole("button", { name: evil, exact: true }).click();
  await expect(cell(page, 0, 2)).toHaveText(evil);
  await expect(panel(page).locator("img")).toHaveCount(0);
  expect(alerts).toBe(0);
  client.close();
});

test("of 5,000 rows only those in view are drawn, and scrolling through them does not pause", async ({ admin: page, server }) => {
  const rows = Array.from({ length: 5_000 }, (_unused, index) => `Item ${index + 2},${index},=B${index + 2}*2,no`);
  const { client, text } = await begin(page, server, `Name,N [number],Twice [number],Done [yes/no]\n${rows.join("\n")}`);
  await expect(cell(page, 2, 2)).toHaveText("0");
  await expect(grid(page)).toHaveAttribute("aria-rowcount", "5001");
  const drawn = () => grid(page).getByRole("row").count();
  expect(await drawn()).toBeLessThan(100);
  const longest = await grid(page).evaluate(async (element) => {
    let most = 0;
    let last = performance.now();
    for (let top = 0; top < element.scrollHeight; top += 1_600) {
      element.scrollTop = top;
      await new Promise((done) => { requestAnimationFrame(done); });
      const at = performance.now();
      most = Math.max(most, at - last);
      last = at;
    }
    return most;
  });
  // Said and not judged, because the computer may be busy with other things.
  test.info().annotations.push({ type: "longest pause while scrolling", description: `${Math.round(longest)} ms` });
  await expect(cell(page, 0, 5_001)).toBeInViewport();
  expect(await drawn()).toBeLessThan(100);
  await cell(page, 0, 5_001).click();
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(cell(page, 0, 2)).toBeFocused();
  await expect(cell(page, 0, 2)).toBeInViewport();
  await page.keyboard.press("ControlOrMeta+End");
  await expect(grid(page).getByRole("checkbox", { name: "Done, row 5001" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await text()).endsWith("*2,yes")).toBe(true);
  client.close();
});

test("rows and columns are added and removed, formulas follow, and it can be taken back", async ({ admin: page, server }) => {
  const { client, text } = await begin(page, server);
  await panel(page).getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(cell(page, 0, 5)).toBeFocused();
  await page.keyboard.type("Soap");
  await page.keyboard.press("Enter");
  await expect.poll(text).toBe(`${list}Soap,,,,\n`);
  await cell(page, 0, 2).click();
  await menu(page, /^Row 2$/, "Add a row above");
  await expect(cell(page, 0, 2)).toBeFocused();
  await expect(cell(page, 0, 3)).toHaveText("Tent");
  await expect.poll(text).toContain("=B4*2");
  await menu(page, /^Row 2$/, "Remove row 2");
  await expect.poll(text).toBe(`${list}Soap,,,,\n`);
  await cell(page, 0, 2).click();
  await menu(page, /^Column A$/, "Add a column after");
  const dialog = page.getByRole("dialog", { name: "Add a column" });
  await dialog.getByLabel("Name", { exact: true }).fill("Bag");
  await dialog.getByLabel("What it holds").selectOption("choice");
  await dialog.getByLabel("Choices").fill("red, blue");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(text).toContain("What,Bag [red|blue],Pieces [number]");
  await expect.poll(text).toContain("=C3*2");
  await cell(page, 1, 2).click();
  await menu(page, /^Column B$/, "Remove “Bag”");
  await expect.poll(text).toBe(`${list}Soap,,,,\n`);
  await panel(page).getByRole("button", { name: "Undo" }).click();
  await expect(grid(page).getByRole("columnheader")).toHaveCount(6);
  await expect.poll(text).toContain("What,Bag [red|blue],Pieces [number]");
  client.close();
});

test("a change from elsewhere comes in while somebody writes, and the cell goes with its row", async ({ admin: page, server }) => {
  const { client, text, save } = await begin(page, server);
  await cell(page, 0, 3).click();
  await page.keyboard.type("Warm s");
  await save(list.replace("Tent,1", "Map,1,,,\nTent,2"));
  await expect(cell(page, 0, 2)).toHaveText("Map");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Warm s");
  await page.keyboard.type("ocks");
  await page.keyboard.press("Enter");
  await expect(cell(page, 0, 5)).toBeFocused();
  await expect.poll(text).toBe(list.replace("Tent,1", "Map,1,,,\nTent,2").replace("Socks", "Warm socks"));

  // Its row is removed: nothing is written into another one, and the words can be copied.
  await cell(page, 0, 4).click();
  await page.keyboard.type("Lost words");
  await save((await text()).replace(/Warm socks.*\n/, ""));
  await expect(page.getByText("The row you were writing in was removed. What you wrote is not in the sheet.")).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  expect(await text()).not.toContain("Lost words");
  client.close();
});

test("without a connection the cells stay, and a row that was changed elsewhere meanwhile is there twice", async ({ admin: page, server }) => {
  const { client, text, save } = await begin(page, server);
  const open = new Set<{ close: () => unknown }>();
  let isCut = false;
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    if (isCut) return void socket.close();
    open.add(socket);
    socket.connectToServer();
  });
  await reload(page);
  isCut = true;
  for (const socket of open) void socket.close();
  await cell(page, 0, 3).click();
  await page.keyboard.type("Stockings");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByText("Not saved: no connection. Your text stays here.")).toBeVisible();
  await save(list.replace("Socks,6", "Socks,9"));
  isCut = false;
  await page.reload();
  await panel(page).getByRole("button", { name: "Use it" }).click();
  await expect(panel(page).getByText("This row was changed in another window as well. Both are kept; look at row 3.")).toBeVisible();
  await panel(page).getByRole("button", { name: "Show the row" }).click();
  await expect(cell(page, 0, 3)).toBeFocused();
  expect(await firstCells(page)).toEqual(["Tent", "Socks", "Stockings", "Bread"]);
  await expect.poll(text).toContain("Socks,9,2026-12-24,,open\nStockings,6,2026-12-24,,open\n");
  client.close();
});

test("a cell that is still open is saved when the panel is closed", async ({ admin: page, server }) => {
  const { client, text } = await begin(page, server);
  await cell(page, 0, 2).click();
  await page.keyboard.type("Tarp");
  await page.evaluate("location.hash = '#/new'");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(text).toBe(list.replace("Tent", "Tarp"));
  client.close();
});

test("a sheet does not hold the panel or the focus of somebody who writes a message", async ({ admin: page, server }) => {
  await send(page, "Hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await box(page).fill("Half a mess");
  const { client, conversationId } = await ada(server, page);
  await expect(cell(page, 0, 2)).toHaveText("Tent");
  await expect(box(page)).toBeFocused();
  await client.call("panel.create", { conversationId, type: "markdown", title: "Second", content: "Other" });
  await expect(panel(page).getByRole("heading", { name: "Second" })).toBeVisible();
  client.close();
});

test("a text that is no sheet is shown as it is, and an earlier version is not written in", async ({ admin: page, server, script }) => {
  const { client, text } = await begin(page, server, "# Empty\n");
  await expect(panel(page).getByText("This sheet could not be read. Correct it as text.")).toBeVisible();
  await expect(panel(page).getByText("# Empty")).toBeVisible();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Filled it in." } : { calls: [{ name: "panel", args: { action: "update", title: "Packing", content: list } }] }));
  await send(page, "Fill it in");
  await expect(page.getByRole("article").getByText("Filled it in.")).toBeVisible();
  await expect(cell(page, 0, 2)).toHaveText("Tent");
  await expect(panel(page).getByRole("button", { name: "Edit as text" })).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Older version" }).click();
  await expect(panel(page).locator("iframe")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Add a row" })).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Newer version" }).click();
  await expect(cell(page, 0, 2)).toHaveText("Tent");
  expect(await text()).toBe(list);
  client.close();
});

test("on a phone the first column stays and rows are easy to touch; nothing is cut off, in light and dark", async ({ admin: page, server }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = "Thing to pack,Pieces [number],Until [date],Packed [yes/no],State [open|done],Note\nTent,1,2026-12-30,yes,open,\"The blue one, from the cellar behind the bicycles\"\nSocks,six,2026-12-24,,open,\nBread,=B9*2,,yes,done,\nSum,=SUM(B2:B2),,,,\n# Costs\nWhat,Euros [number]\nTrain,120\n";
  const { client } = await begin(page, server, wide);
  await expect(cell(page, 0, 2)).toBeVisible();
  expect((await cell(page, 0, 2).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await grid(page).evaluate((element) => { element.scrollLeft = 400; });
  await expect(cell(page, 0, 2)).toBeInViewport({ ratio: 1 });
  await expect(cell(page, 1, 2)).not.toBeInViewport();
  /** An open cell closes when the width of the page changes, a moment later, so it is opened again. */
  const picture = async (name: string, prepare = async () => {}) => {
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      const isResized = page.viewportSize()?.width !== width;
      await page.setViewportSize({ width, height: 800 });
      if (isResized) await expect(field(page)).toHaveCount(0);
      await page.emulateMedia({ colorScheme });
      await prepare();
      expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), `${name} at ${width}`).toBe(true);
      expect(await page.evaluate("[...document.querySelectorAll('.panel .item-bar, .sheet-bar, .sheet-foot, dialog[open]')].filter((each) => each.scrollWidth > each.clientWidth + 1).map((each) => each.className)"), `${name} at ${width}`).toEqual([]);
      if (process.env.NH_SCREENSHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `test-results/sheet/${name}-${width}-${colorScheme}.png`, animations: "disabled" }); }
    }
  };
  await picture("scrolled");
  await grid(page).evaluate((element) => { element.scrollLeft = 0; });
  await grid(page).getByRole("columnheader").first().getByRole("button").click();
  await picture("writing", async () => {
    if (await field(page).isVisible()) return;
    await cell(page, 5, 2).click();
    await cell(page, 5, 2).click();
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toBeInViewport();
  });
  await page.keyboard.press("Escape");
  await menu(page, /^Column F$/, "Add a column after");
  await picture("column");
  client.close();
});
