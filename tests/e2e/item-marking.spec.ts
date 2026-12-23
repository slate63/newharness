import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

const plan = "# Trip\n\nThe budget is 900 euros.\n\nWe leave on Monday. [The hotel](https://hotel.example/) is by the sea.\n\n- Tea\n- Bread";
const talk = "# Harbour\n\nFor the council\nNotes:\nSay hello.\n---\n## Cost\n\n2 million a year";
const page_ = "<!doctype html><html><head><title>Tea</title></head><body><main><h1 id=\"top\">Tea house</h1><p>Open from nine.</p><p>Open from nine.</p><a href=\"https://tea.example/\">Our shop</a></main></body></html>";

const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const frame = (page: Page) => page.frameLocator("iframe.item-frame:not(.item-frame-next)");
const about = (page: Page) => page.locator(".composer .about-line");
const ask = (page: Page) => panel(page).getByRole("button", { name: "Ask for a change", exact: true });
const pointButton = (page: Page) => panel(page).getByRole("button", { name: "Point at a part", exact: true });
const picture = async (page: Page, name: string) => { if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/marking/${name}.png`, animations: "disabled" }); };
const looks = [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]] as const;

/** Puts an item into a new chat and opens it beside the chat. */
async function show(page: Page, server: TestServer, type: "markdown" | "slides" | "html", content: string) {
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const { id: conversationId } = await client.call("conversations.create", { kind: "chat" });
  const { accounts, spaces, panel: items } = server.core.services;
  const { id } = items.create(spaces.get(accounts.users()[0]!.id), conversationId, { type, title: "Plan", content, language: "" });
  await page.goto(`http://localhost:${server.port}/#/c/${conversationId}`);
  await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();
  await expect(panel(page)).toBeVisible();
  const text = async () => (await client.call("panel.content", { conversationId, id })).content;
  const save = async (next: string) => client.call("panel.save", { conversationId, id, baseHash: (await client.call("panel.content", { conversationId, id })).hash, content: next });
  /** The passage that was kept with the last message. */
  const sent = async () => (await client.call("conversations.open", { id: conversationId })).events.flatMap((event) => (event.kind === "user" ? [event.body.about] : [])).at(-1);
  return { client, text, save, sent };
}
const frames = (page: Page) => page.locator("iframe.item-frame");
/** Turns pointing on and waits until the frame that takes part in it is there. It gets the focus. */
async function point(page: Page): Promise<void> {
  await pointButton(page).click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.matches("iframe.item-frame"))).toBe(true);
  await expect(frames(page)).toHaveCount(1);
}
/** Gives the page another look and waits until the item is drawn in it. */
async function look(page: Page, width: number, colorScheme: "light" | "dark"): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await expect(frames(page)).toHaveCount(1);
  const before = await frames(page).getAttribute("src");
  const isOther = (await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)) !== (colorScheme === "dark");
  await page.emulateMedia({ colorScheme });
  if (isOther) await expect(frames(page)).not.toHaveAttribute("src", before!);
  await expect(frames(page)).toHaveCount(1);
}
/** Selects the words of a paragraph as a person does, with three clicks. */
const select = (page: Page, text: string) => frame(page).getByText(text).click({ clickCount: 3 });

test("a paragraph chosen in the drawn document goes with the next message, and can be removed before", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Done." }));
  const { client, sent } = await show(page, server, "markdown", plan);
  await select(page, "The budget is 900 euros.");
  await expect(frame(page).locator(".block-marked")).toHaveText("The budget is 900 euros.");
  await ask(page).click();
  await expect(about(page)).toHaveText("About: The budget is 900 euros.");
  await expect(box(page)).toBeFocused();
  // Alone it cannot be sent.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(about(page)).toHaveCount(0);

  await ask(page).click();
  await expect(about(page)).toBeVisible();
  for (const [width, colorScheme] of looks) {
    await look(page, width, colorScheme);
    if (width === 1280) { await select(page, "The budget is 900 euros."); await expect(ask(page)).toBeInViewport({ ratio: 1 }); await picture(page, `document-${width}-${colorScheme}`); }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await send(page, "make it 1,100");
  await expect(page.getByRole("article").getByText("Done.")).toBeVisible();
  await expect(about(page)).toHaveCount(0);
  await expect(page.getByRole("article", { name: "You" }).getByText("About: The budget is 900 euros.")).toBeVisible();
  expect(await sent()).toMatchObject({ from: plan.indexOf("The budget"), text: "The budget is 900 euros." });

  // An earlier message keeps its passage when it is written anew.
  await page.getByRole("button", { name: "Edit message" }).click();
  await page.getByRole("textbox", { name: "Edit message" }).fill("make it 1,200");
  await page.getByRole("button", { name: "Send edited message" }).click();
  await expect(page.getByRole("article", { name: "You" }).getByText("make it 1,200")).toBeVisible();
  expect(await sent()).toMatchObject({ text: "The budget is 900 euros." });
  client.close();
});

test("a passage of text that has changed is refused, and stands above the box again", async ({ admin: page, server }) => {
  const { client, save } = await show(page, server, "markdown", plan);
  await select(page, "The budget is 900 euros.");
  await ask(page).click();
  await expect(about(page)).toBeVisible();
  await save(plan.replace("900", "950"));
  await send(page, "make it 1,100");
  await expect(page.getByText("“Plan” has changed. Mark the passage again.")).toBeVisible();
  await expect(about(page)).toHaveText("About: The budget is 900 euros.");
  await expect(box(page)).toHaveValue("make it 1,100");
  client.close();
});

test("several blocks are chosen by tapping, with the keyboard, and links stay closed meanwhile", async ({ admin: page, server }) => {
  const { client } = await show(page, server, "markdown", plan);
  await point(page);
  await expect(panel(page).getByText("Tap the part you mean. With Shift you can take several. Escape ends it.")).toBeVisible();
  await frame(page).getByRole("link", { name: "The hotel" }).click();
  await expect(frame(page).locator(".block-marked")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await frame(page).getByRole("button", { name: "Choose: Trip" }).focus();
  await page.keyboard.press("Enter");
  await expect(frame(page).locator(".block-marked")).toHaveText(/^Trip/);
  await frame(page).getByRole("button", { name: /^Choose: The budget/ }).focus();
  await page.keyboard.press("Shift+Enter");
  await expect(frame(page).locator(".block-marked")).toHaveCount(2);
  for (const [width, colorScheme] of looks) {
    // Another theme draws the item anew, and what was marked goes with it.
    await look(page, width, colorScheme);
    await frame(page).getByRole("heading", { name: "Trip" }).click();
    await expect(ask(page)).toBeInViewport({ ratio: 1 });
    await picture(page, `pointing-${width}-${colorScheme}`);
  }
  await ask(page).click();
  // On a phone the box is behind the panel, which goes.
  await expect(panel(page)).toHaveCount(0);
  await expect(about(page)).toHaveText(/^About: # Trip/);
  await expect(box(page)).toBeFocused();
  for (const colorScheme of ["light", "dark"] as const) { await page.emulateMedia({ colorScheme }); await picture(page, `asked-390-${colorScheme}`); }
  client.close();
});

test("Escape ends pointing in the frame and beside it, and leaves the panel open", async ({ admin: page, server }) => {
  const { client } = await show(page, server, "markdown", plan);
  const hint = panel(page).getByText(/^Tap the part you mean/);
  await point(page);
  await frame(page).getByRole("button", { name: "Choose: Trip" }).focus();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(frames(page)).toHaveCount(1);
  await point(page);
  await pointButton(page).focus();
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  client.close();
});

test("a block of a slide is chosen by its place in the whole text", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Done." }));
  const { client, sent } = await show(page, server, "slides", talk);
  await select(page, "2 million a year");
  await ask(page).click();
  await expect(about(page)).toHaveText("About: 2 million a year");
  await send(page, "in euros");
  await expect(page.getByRole("article").getByText("Done.")).toBeVisible();
  expect(await sent()).toMatchObject({ from: talk.indexOf("2 million"), text: "2 million a year" });
  client.close();
});

test("a selection in the editor is asked about, with what was typed a moment ago", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Done." }));
  const { client, sent } = await show(page, server, "markdown", plan);
  await panel(page).getByRole("button", { name: "Edit", exact: true }).click();
  const line = panel(page).getByRole("textbox", { name: "Text of Plan" }).locator(".cm-line", { hasText: "budget" });
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Each.");
  await expect(ask(page)).toHaveCount(0);
  await page.keyboard.press("Shift+Home");
  await ask(page).click();
  await expect(about(page)).toHaveText("About: The budget is 900 euros. Each.");
  await send(page, "make it 1,100");
  await expect(page.getByRole("article").getByText("Done.")).toBeVisible();
  expect(await sent()).toMatchObject({ text: "The budget is 900 euros. Each." });
  client.close();
});

test("a passage that is too long is not offered to be asked about, and the reason is said", async ({ admin: page, server }) => {
  const { client } = await show(page, server, "markdown", `# Long\n\n${"word ".repeat(1700)}`);
  await frame(page).getByText("word word").click({ clickCount: 3, position: { x: 20, y: 10 } });
  await expect(panel(page).getByText("Mark a shorter passage: at most 8,000 characters.")).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  client.close();
});

test("one paragraph is edited by itself, while another window writes above it", async ({ admin: page, server }) => {
  const { client, text, save } = await show(page, server, "markdown", plan);
  await select(page, "The budget is 900 euros.");
  await panel(page).getByRole("button", { name: "Edit here", exact: true }).click();
  const small = panel(page).getByRole("textbox", { name: "A part of Plan" });
  await expect(small).toBeFocused();
  await expect(small).toHaveText("The budget is 900 euros.");
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Each.");
  await expect.poll(text).toBe(plan.replace("900 euros.", "900 euros. Each."));
  await expect(frame(page).getByText("The budget is 900 euros. Each.")).toBeVisible();
  await save((await text()).replace("# Trip", "# The long trip to the sea"));
  await expect(frame(page).getByText("The long trip to the sea")).toBeVisible();
  await expect(small).toHaveText("The budget is 900 euros. Each.");
  await page.keyboard.type(" Really.");
  await expect.poll(text).toBe(plan.replace("900 euros.", "900 euros. Each. Really.").replace("# Trip", "# The long trip to the sea"));
  for (const [width, colorScheme] of looks) {
    await look(page, width, colorScheme);
    await expect(small).toBeInViewport();
    await picture(page, `piece-${width}-${colorScheme}`);
  }
  await panel(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(small).toHaveCount(0);
  client.close();
});

test("a heading of a page is pointed at, and found in its source", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Done." }));
  const { client, sent } = await show(page, server, "html", page_);
  await expect(frame(page).getByRole("heading", { name: "Tea house" })).toBeVisible();
  await point(page);
  await frame(page).getByRole("heading", { name: "Tea house" }).hover();
  for (const [width, colorScheme] of looks) {
    await look(page, width, colorScheme);
    await frame(page).getByRole("link", { name: "Our shop" }).hover();
    await frame(page).getByRole("heading", { name: "Tea house" }).hover();
    await picture(page, `page-${width}-${colorScheme}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await frame(page).getByRole("heading", { name: "Tea house" }).click();
  await expect(about(page)).toHaveText('About: <h1 id="top">Tea house</h1>');
  await expect(panel(page).getByText(/^Tap the part you mean/)).toHaveCount(0);
  await send(page, "make it larger");
  await expect(page.getByRole("article").getByText("Done.")).toBeVisible();
  expect(await sent()).toMatchObject({ from: page_.indexOf("<h1"), text: '<h1 id="top">Tea house</h1>' });

  // What stands there twice is only described. This time with the keyboard, which works in the frame at once.
  await expect(frames(page)).toHaveCount(1);
  await point(page);
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(about(page)).toHaveText("About: <p>Open from nine.</p>");
  await send(page, "from ten");
  await expect.poll(sent).toMatchObject({ from: null, text: "<p>Open from nine.</p>" });
  client.close();
});

test.describe("a page that means harm", () => {
  test.use({ hostile: true });
  const reports = (part: string) => `for (let i = 0; i < 100; i++) parent.postMessage({ type: "pointed", part: "${part} " + i }, "*");`;
  test("is heard once while somebody points, and not at all otherwise", async ({ admin: page, server, browserName }) => {
    test.skip(browserName !== "chromium", "only there does a page's own script run");
    const { client } = await show(page, server, "html", `<!doctype html><p>Page</p><script>${reports("early")} parent.postMessage({ type: "marked", from: 0, to: 5 }, "*"); addEventListener("message", () => { ${reports("asked")} });</script>`);
    await expect(frame(page).getByText("Page")).toBeVisible();
    // After its answer to this, all it had said before was heard as well.
    const ping = () => page.evaluate(() => new Promise<void>((resolve) => { let count = 0; addEventListener("message", () => { if (++count === 100) resolve(); }); (document.querySelector("iframe.item-frame") as HTMLIFrameElement).contentWindow!.postMessage("say it", "*"); }));
    await ping();
    await expect(about(page)).toHaveCount(0);
    await expect(ask(page)).toHaveCount(0);
    await pointButton(page).click();
    await expect(about(page)).toHaveText("About: early 0");
    await expect(pointButton(page)).toHaveAttribute("aria-pressed", "false");
    await expect(frames(page)).toHaveCount(1);
    await ping();
    await expect(about(page)).toHaveText("About: early 0");
    client.close();
  });
  test("gets no other file of the app where its script may not run", async ({ admin: page, server, browserName }) => {
    test.skip(browserName === "chromium", "there its own script runs, with these files");
    const { client } = await show(page, server, "html", '<!doctype html><p id="out" onclick="this.textContent = \'taken\'">Page</p><script src="/panel-lib/d3.js"></script><script type="module" src="/panel-lib/viewer.js"></script><script>document.getElementById("out").textContent = "taken"</script>');
    const got: string[] = [];
    page.on("response", (response) => { if (response.url().includes("/panel-lib/") && response.ok()) got.push(new URL(response.url()).pathname); });
    await point(page);
    await expect(frame(page).getByText("Page")).toBeVisible();
    const inner = page.frames().find((each) => each.url().includes("/panel/"))!;
    expect(await inner.evaluate(() => typeof (globalThis as { d3?: unknown }).d3)).toBe("undefined");
    expect([...new Set(got)]).toEqual(["/panel-lib/point.js"]);
    await frame(page).getByText("Page").click();
    await expect(about(page)).toHaveText(/^About: <p id="out"/);
    client.close();
  });
});
