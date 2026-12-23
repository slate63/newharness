import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { drawnGif, drawnPng, png, svg } from "../fixtures/pictures.ts";
import { box, expect, send, test } from "./helpers.ts";
import { fits, setup, wideLetters } from "./making.ts";

const mine = (page: Page) => page.getByRole("article", { name: "You" });
const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const composer = (page: Page) => page.locator(".composer");
type File = { name: string; mimeType: string; buffer: Buffer };
const plan: File = { name: "plan.png", mimeType: "image/png", buffer: drawnPng(1000, 600) };
const wave = drawnGif(160, 100, [[200, 30, 30], [30, 160, 60], [40, 60, 200]]);
const hostile = svg('width="300" height="600"', '<script>top.document.title = "taken"; document.title = "taken";</script><image href="https://elsewhere.example/p.png" width="9" height="9"/><rect width="300" height="200" fill="teal" onload="top.taken = true"/>');

async function attach(page: Page, ...files: File[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles(files);
}
const uploaded = (page: Page) => expect(composer(page)).not.toContainText("Uploading");
const sizeOf = async (of: Locator) => { const { width = 0, height = 0 } = (await of.boundingBox()) ?? {}; return [Math.round(width), Math.round(height)]; };
/** Whether the picture itself has arrived and was drawn. */
const drawn = (picture: Locator) => expect.poll(() => picture.evaluate((each: HTMLImageElement) => each.complete && each.naturalWidth > 0)).toBe(true);
const asked = (page: Page) => { const found: string[] = []; page.on("request", (request) => { if (request.url().includes("/api/picture")) found.push(request.url()); }); return found; };

test("an attached picture stands in the message in its size before it arrives, and opens large", async ({ admin: page, server }) => {
  const { chat } = await setup(page, server);
  await chat();
  server.model.script = () => ({ text: "A plan. ![elsewhere](https://elsewhere.example/p.png)" });
  await attach(page, plan);
  await uploaded(page);
  let arrive = () => {};
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  await page.route("**/api/picture?*", async (route) => { await held; await route.continue(); });
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("A plan.");
  // Only its address is told, and nothing is asked of that host.
  await expect(reply(page).getByRole("link", { name: "Image: elsewhere" })).toBeVisible();
  await expect(reply(page).getByRole("img")).toHaveCount(0);

  const picture = mine(page).getByRole("img", { name: "plan.png" });
  expect(await sizeOf(picture)).toEqual([400, 240]);
  const before = await reply(page).boundingBox();
  arrive();
  await drawn(picture);
  expect(await sizeOf(picture)).toEqual([400, 240]);
  expect(await reply(page).boundingBox()).toEqual(before);

  const open = mine(page).getByRole("button", { name: "plan.png" });
  await open.focus();
  await page.keyboard.press("Enter");
  const large = page.getByRole("dialog", { name: "plan.png" });
  await drawn(large.getByRole("img", { name: "plan.png" }));
  const [width = 0, height = 0] = await sizeOf(large.getByRole("img"));
  expect(width).toBeGreaterThan(800);
  expect(Math.abs(width / height - 1000 / 600)).toBeLessThan(0.02);
  await page.keyboard.press("Escape");
  await expect(large).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await large.getByRole("button", { name: "Close" }).click();
  await expect(open).toBeFocused();
});

test("the message box shows a small picture of a file from this device and gives its address back", async ({ admin: page }) => {
  await page.addInitScript(() => {
    const open = new Set<string>();
    Object.assign(window, { openAddresses: open });
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (of: Blob) => { const address = createObjectURL.call(URL, of); open.add(address); return address; };
    URL.revokeObjectURL = (address: string) => { open.delete(address); revokeObjectURL.call(URL, address); };
  });
  await page.reload();
  const open = () => page.evaluate(() => (window as unknown as { openAddresses: Set<string> }).openAddresses.size);
  await expect(box(page)).toBeVisible();
  const requests = asked(page);
  // In a new chat nothing was sent to the server yet.
  await attach(page, plan, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") }, { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("no picture") });
  const chips = composer(page).getByRole("listitem");
  await expect(chips).toHaveCount(3);
  const small = chips.first().getByRole("img", { name: "plan.png" });
  await drawn(small);
  expect(await sizeOf(small)).toEqual([40, 40]);
  await expect(composer(page).getByRole("img")).toHaveCount(1);
  // A chip with a picture is as high as one without.
  expect((await sizeOf(chips.first()))[1]).toBe((await sizeOf(chips.nth(1)))[1]);
  await chips.first().getByRole("button", { name: "plan.png", exact: true }).click();
  await drawn(page.getByRole("dialog", { name: "plan.png" }).getByRole("img"));
  await page.keyboard.press("Escape");
  await expect(chips.first().getByRole("button", { name: "plan.png", exact: true })).toBeFocused();
  await expect(chips).toHaveCount(3);
  await expect.poll(open).toBe(1);
  await chips.first().getByRole("button", { name: "Remove plan.png" }).click();
  await expect(chips).toHaveCount(2);
  await expect.poll(open).toBe(0);
  expect(requests).toEqual([]);
});

test("a file that is no picture to draw is said to be so, and a drawing runs nothing", async ({ admin: page, server }) => {
  const { chat, making } = await setup(page, server);
  await chat();
  const requests = asked(page);
  await making({ "huge.png": png(12_000, 9_000) }, "Huge.");
  const cards = reply(page).getByRole("list", { name: "Files" });
  const tooLarge = "Too large to show here: 12,000 × 9,000. Download it.";
  await expect(cards).toContainText(tooLarge);
  await cards.getByRole("button", { name: "Open: huge.png" }).click();
  await expect(panel(page)).toContainText(tooLarge);
  await panel(page).getByRole("button", { name: "All files" }).click();
  await expect(panel(page).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("img", { name: "huge.png" })).toHaveCount(0);
  expect(requests).toEqual([]);

  // An attachment has no download, so none is promised.
  await attach(page, { name: "wall.png", mimeType: "image/png", buffer: png(12_000, 9_000) }, { name: "drawing.svg", mimeType: "image/svg+xml", buffer: hostile });
  await expect(composer(page).getByText("Read as text")).toBeVisible();
  await making({ "drawing.svg": hostile, "torn.png": Buffer.concat([png(300, 200).subarray(0, 40), Buffer.alloc(50)]), "odd.png": Buffer.alloc(300) }, "Drawn.");
  await expect(reply(page).last()).toContainText("Drawn.");
  await expect(mine(page).last()).toContainText("Too large to show here: 12,000 × 9,000.");
  await expect(mine(page).last()).not.toContainText("Download it.");

  await drawn(mine(page).last().getByRole("img", { name: "drawing.svg" }));
  const made = reply(page).last().getByRole("list", { name: "Files" });
  await drawn(made.getByRole("img", { name: "drawing.svg" }));
  await expect(made.getByRole("listitem").filter({ hasText: "torn.png" })).toContainText("This picture cannot be shown. Download it.");
  // Its source arrives after it and must not make it smaller.
  await page.evaluate(() => {
    const seen = new Set<string>();
    Object.assign(window, { widthsSeen: seen });
    new MutationObserver(() => { const width = document.querySelector<HTMLElement>(".picture-place .picture")?.style.width; if (width) seen.add(width); }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  await made.getByRole("button", { name: "Open: drawing.svg" }).click();
  await drawn(panel(page).getByRole("img", { name: "drawing.svg" }));
  await expect(panel(page).getByRole("region", { name: "drawing.svg" })).toContainText("<script>");
  expect(await page.evaluate(() => [...(window as unknown as { widthsSeen: Set<string> }).widthsSeen])).toEqual(["120px"]);
  expect(await page.title()).not.toContain("taken");
  expect(await page.evaluate(() => "taken" in window)).toBe(false);
  await made.getByRole("button", { name: "Open: odd.png" }).click();
  await expect(panel(page)).toContainText("This picture cannot be shown. Download it.");
});

/** The colour in the middle, of what lies on top. */
const colourOf = (button: Locator) => button.evaluate((each) => {
  const top = each.querySelector("canvas") ?? (each.querySelector("img") as HTMLImageElement);
  const copy = document.createElement("canvas");
  copy.width = copy.height = 1;
  const pen = copy.getContext("2d") as CanvasRenderingContext2D;
  pen.drawImage(top, 0, 0, 1, 1);
  return [...pen.getImageData(0, 0, 1, 1).data];
});

test("a moving picture can be stopped, and stands still from the start where less motion is wanted", async ({ admin: page, server }) => {
  const { chat, making } = await setup(page, server);
  await chat();
  await making({ "wave.gif": wave }, "Waves.");
  const cards = reply(page).getByRole("list", { name: "Files" });
  const picture = cards.getByRole("button", { name: "wave.gif", exact: true });
  await drawn(cards.getByRole("img", { name: "wave.gif" }));
  const size = await sizeOf(cards.getByRole("listitem"));
  await expect(picture.locator("canvas")).toHaveCount(0);
  await cards.getByRole("button", { name: "Stop: wave.gif" }).focus();
  await page.keyboard.press("Enter");
  await expect(picture.locator("canvas")).toHaveCount(1);
  expect((await colourOf(picture))[3]).toBe(255);
  await expect(cards.getByRole("button", { name: "Play: wave.gif" })).toBeFocused();
  expect(await sizeOf(cards.getByRole("listitem"))).toEqual(size);
  await page.keyboard.press("Enter");
  await expect(picture.locator("canvas")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(cards.getByRole("button", { name: "Play: wave.gif" })).toBeVisible();
  await expect.poll(async () => (await colourOf(picture))[3]).toBe(255);
  await picture.click();
  const large = page.getByRole("dialog", { name: "wave.gif" });
  await large.getByRole("button", { name: "Play: wave.gif" }).click();
  await expect(large.locator("canvas")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(cards.getByRole("button", { name: "Play: wave.gif" })).toBeVisible();
  // Too small for a button of its own, so it never moves there.
  await page.getByRole("button", { name: "Files (1)" }).click();
  await expect(panel(page).getByRole("listitem").locator("canvas")).toHaveCount(1);
});

test("pictures of a workspace are shown, a newer one replaces the old, and nothing is wider than a phone", async ({ admin: page, server }) => {
  const { ada, services, space, chat, making } = await setup(page, server);
  const { id } = await ada.call("workspaces.create", { kind: "scratch", name: "Website" });
  const file = join(services.workspaceManager.rootFor(space, id).host, "chart.png");
  writeFileSync(file, plan.buffer);
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await page.getByRole("button", { name: /^chart\.png/ }).click();
  const view = page.getByRole("region", { name: "chart.png" });
  await drawn(view.getByRole("img", { name: "chart.png" }));
  // A command wrote it anew, which tells the page nothing.
  writeFileSync(file, drawnPng(300, 300));
  await view.getByRole("button", { name: "Close the file" }).click();
  await page.getByRole("button", { name: /^chart\.png/ }).click();
  await drawn(view.getByRole("img", { name: "chart.png" }));
  expect(await sizeOf(view.getByRole("img", { name: "chart.png" }))).toEqual([300, 300]);

  await page.setViewportSize({ width: 320, height: 720 });
  await wideLetters(page);
  await fits(page);
  await chat();
  await wideLetters(page);
  const long = "a-very-long-name-without-any-space-in-it-that-goes-on-and-on-for-the-whole-year-2026.png";
  await attach(page, { ...plan, name: long }, { name: "wall.png", mimeType: "image/png", buffer: png(12_000, 9_000) });
  await expect(composer(page).getByRole("img", { name: long })).toBeVisible();
  await uploaded(page);
  await fits(page);
  await making({ [long]: plan.buffer, "wave.gif": wave, "huge.png": png(12_000, 9_000), "thin.png": drawnPng(2000, 4), "tall.png": drawnPng(4, 2000), "table.csv": "a,b\n" }, "Many.");
  await expect(reply(page).last()).toContainText("Many.");
  await fits(page);
  const [width = 0, height = 0] = await sizeOf(mine(page).getByRole("img", { name: long }));
  expect(Math.abs(width / height - 1000 / 600)).toBeLessThan(0.02);
  await mine(page).getByRole("button", { name: long }).click();
  await fits(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Files (6)" }).click();
  await fits(page);
  await panel(page).getByRole("button", { name: "wave.gif", exact: true }).last().click();
  await fits(page);
});

test("a picture that the model program refuses is said between the message and the reply", async ({ admin: page, server }) => {
  const { ada, space, chat } = await setup(page, server);
  const id = await chat();
  await ada.call("models.updateModel", { ref: space.conversation(id).model, vision: true });
  server.model.script = (request) => (JSON.stringify(request.messages).includes('"image_url"') ? { error: { status: 415, message: "unsupported image" } } : { text: "I cannot see it." });
  await attach(page, { ...plan, name: "photo.png" });
  await uploaded(page);
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("I cannot see it.");
  const said = page.getByText("The model program did not accept photo.png, so the model has not seen it.", { exact: true });
  await expect(said).toBeVisible();
  await expect(mine(page).getByRole("list", { name: "Attached files" })).toContainText("Not seen by the model");
  await expect(mine(page)).not.toContainText("Shown to the model");
  await page.setViewportSize({ width: 320, height: 720 });
  await wideLetters(page);
  await fits(page);
  await page.reload();
  await expect(said).toBeVisible();
});
