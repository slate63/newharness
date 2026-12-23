import { readdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { type Page, test as plain } from "@playwright/test";
import { pictureOf } from "../../packages/core/src/pictures/header.ts";
import { place, withPlace } from "../fixtures/pictures.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

const composer = (page: Page) => page.locator(".composer");
const chip = (page: Page) => composer(page).getByRole("listitem");
const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
const clip = (page: Page) => page.getByRole("button", { name: "Attach files" });
const warning = "This photo still holds the place it was taken.";
const photoName = /^Photo \d{4}-\d\d-\d\d \d\d\.\d\d\.jpg$/;

/** A photo as a phone writes it, 4,000 by 3,000 points. Held upright its top is red and its bottom blue. */
async function photo(page: Page, orientation = 6): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [4000, 3000];
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    pen.fillStyle = "#d02020";
    pen.fillRect(0, 0, 2000, 3000);
    pen.fillStyle = "#2030d0";
    pen.fillRect(2000, 0, 2000, 3000);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1] ?? "";
  });
  return withPlace(withoutNotes(Buffer.from(base64, "base64")), orientation);
}
/** The parts of a JPEG before the picture itself that hold notes, where a camera or a program writes them. */
function notesOf(bytes: Buffer): { from: number; to: number }[] {
  const found = [];
  for (let at = 2; bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
    const to = at + 2 + bytes.readUInt16BE(at + 2);
    if (bytes[at + 1] === 0xe1) found.push({ from: at, to });
    at = to;
  }
  return found;
}
/** Safari notes the size in every JPEG it makes. In a photo of a camera that would stand beside the camera's own notes. */
const withoutNotes = (bytes: Buffer): Buffer => notesOf(bytes).toReversed().reduce((rest, { from, to }) => Buffer.concat([rest.subarray(0, from), rest.subarray(to)]), bytes);
/** The entry that leads to the list of the place, in either order of bytes. */
const leadsToPlace = [Buffer.from([0x88, 0x25, 0, 4]), Buffer.from([0x25, 0x88, 4, 0])];
async function take(page: Page, buffer: Buffer, name = "IMG_0042.jpg", mimeType = "image/jpeg") {
  await clip(page).tap();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Take a photo" }).tap();
  await (await choosing).setFiles({ name, mimeType, buffer });
}
const filesBelow = (folder: string): string[] => readdirSync(folder, { withFileTypes: true, recursive: true }).filter((each) => each.isFile()).map((each) => join(each.parentPath, each.name));
/** The attached files as they arrived, and whether anything the server keeps names the place or the maker. */
const arrived = (server: TestServer) => filesBelow(join(server.dir, "data")).filter((path) => path.includes("/attachments/")).map((path) => ({ name: path.split("/").at(-1) ?? "", bytes: readFileSync(path) }));
const marks = [place.latitude, place.longitude, Buffer.from(place.maker), Buffer.from(place.city)];
const holdsPlace = (bytes: Buffer): boolean => marks.some((mark) => bytes.includes(mark));
const serverKnows = (server: TestServer) => filesBelow(join(server.dir, "data")).filter((path) => holdsPlace(readFileSync(path)));
const colourAt = (page: Page, bytes: Buffer, down: number) => page.evaluate(async ([data, down]) => {
  const image = new Image();
  image.src = `data:image/jpeg;base64,${data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
  const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
  pen.drawImage(image, 0, 0);
  return [...pen.getImageData(canvas.width / 2, Math.floor(canvas.height * down), 1, 1).data] as [number, number, number, number];
}, [bytes.toString("base64"), down] as const);

/** Takes a photo in a new chat, sends it, and looks at what the server was given. */
async function sendsWithoutPlace(page: Page, server: TestServer) {
  const original = await photo(page);
  for (const mark of marks) expect(original.includes(mark)).toBe(true);
  expect(leadsToPlace.some((entry) => original.includes(entry))).toBe(true);
  expect(pictureOf(original)).toMatchObject({ width: 3000, height: 4000 });
  await take(page, original);
  await expect(chip(page).locator(".chip-name")).toHaveText(photoName);
  await expect(composer(page)).not.toContainText(warning);
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  const files = arrived(server);
  expect(files).toHaveLength(1);
  const { name, bytes } = files[0] as (typeof files)[number];
  expect(name).toMatch(photoName);
  expect(pictureOf(bytes)).toMatchObject({ mediaType: "image/jpeg", width: 1536, height: 2048 });
  const notes = notesOf(bytes).map(({ from, to }) => bytes.subarray(from, to));
  expect(notes.filter((each) => leadsToPlace.some((entry) => each.includes(entry)))).toEqual([]);
  expect(bytes.includes("ns.adobe.com/xap")).toBe(false);
  expect(serverKnows(server)).toEqual([]);
  const [top, bottom] = [await colourAt(page, bytes, 0.1), await colourAt(page, bytes, 0.9)];
  expect(top[0] - top[2]).toBeGreaterThan(100);
  expect(bottom[2] - bottom[0]).toBeGreaterThan(100);
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  test("a photo arrives upright and smaller, without the place where it was taken", async ({ admin: page, server }) => {
    await sendsWithoutPlace(page, server);
  });

  test("a photo that lies on its side already keeps its shape, also in a chat that has begun", async ({ admin: page, server }) => {
    await send(page, "hi");
    await expect(reply(page)).toContainText("Hello from the model.");
    await take(page, await photo(page, 1));
    await expect(chip(page).locator(".chip-name")).toHaveText(photoName);
    await expect(composer(page)).not.toContainText("Uploading");
    expect(arrived(server).map(({ bytes }) => pictureOf(bytes))).toMatchObject([{ mediaType: "image/jpeg", width: 2048, height: 1536 }]);
    expect(serverKnows(server)).toEqual([]);
    // Making it private sends it once more.
    await chip(page).getByRole("checkbox").tap();
    await expect.poll(() => arrived(server).length).toBe(1);
    await expect(composer(page)).not.toContainText("Uploading");
    expect(serverKnows(server)).toEqual([]);
  });

  test("what cannot be drawn again is attached as it is, and the person reads so before sending", async ({ admin: page, server }) => {
    const original = withPlace(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from("no picture")]), 6);
    await take(page, original);
    await expect(chip(page)).toContainText("IMG_0042.jpg");
    await expect(chip(page)).toContainText(warning);
    expect(arrived(server)).toEqual([]);
    await wideLetters(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await fits(page);
    await send(page, "what is this?");
    await expect(reply(page)).toContainText("Hello from the model.");
    expect(arrived(server).map(({ name, bytes }) => [name, bytes.equals(original)])).toEqual([["IMG_0042.jpg", true]]);
    // So the search for the place does find it where it is.
    expect(serverKnows(server)).toHaveLength(1);
  });

  test("a browser that disturbs what is drawn attaches the photo as it is, with the warning", async ({ admin: page }) => {
    const original = await photo(page);
    await page.evaluate(() => {
      const { getImageData } = CanvasRenderingContext2D.prototype;
      CanvasRenderingContext2D.prototype.getImageData = function (this: CanvasRenderingContext2D, ...asked: Parameters<typeof getImageData>) { const read = getImageData.apply(this, asked); read.data[0] = (read.data[0] ?? 0) ^ 1; return read; } as typeof getImageData;
    });
    await take(page, original);
    await expect(chip(page)).toContainText(warning);
  });

  test("the message waits until the photo is ready", async ({ admin: page, server }) => {
    const original = await photo(page);
    await page.evaluate(() => {
      const { toBlob } = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, ...asked: Parameters<typeof toBlob>) { document.addEventListener("go-on", () => toBlob.apply(this, asked), { once: true }); };
    });
    await take(page, original);
    await expect(composer(page).getByRole("status")).toHaveText("Getting the photo ready");
    await send(page, "what is this?");
    await expect(box(page)).toHaveValue("what is this?");
    await expect(chip(page)).toHaveCount(0);
    await page.evaluate(() => document.dispatchEvent(new Event("go-on")));
    await expect(chip(page)).toHaveCount(1);
    await expect(composer(page).getByRole("status")).toHaveCount(0);
    expect(server.model.requests.filter(({ messages }) => JSON.stringify(messages).includes("what is this?"))).toEqual([]);
  });

  test("the camera is asked for a photo, and files are chosen as before", async ({ admin: page }) => {
    await page.evaluate(() => {
      const { click } = HTMLInputElement.prototype;
      HTMLInputElement.prototype.click = function (this: HTMLInputElement) { document.title = `${this.accept} ${this.getAttribute("capture")} ${this.multiple}`; click.call(this); };
    });
    for (const [item, asked] of [["Take a photo", "image/* environment false"], ["Choose a file", " null true"]] as const) {
      await clip(page).tap();
      const choosing = page.waitForEvent("filechooser");
      await page.getByRole("menuitem", { name: item }).tap();
      await choosing;
      expect(await page.evaluate(() => document.title), item).toBe(asked.trim());
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });

  const address = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;
  plain("a photo loses its place at the machine's own address too, without https", async ({ page }) => {
    plain.skip(!address, "this machine has no network");
    const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" }, script: () => ({ text: "Hello from the model." }) });
    try {
      await page.goto(`http://${address}:${server.port}/`);
      expect(await page.evaluate("window.isSecureContext")).toBe(false);
      await page.getByLabel(/setup code/i).fill(server.setupCode());
      await page.getByLabel(/^username/i).fill("ada");
      const fields = page.locator("input[type=password]");
      for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
      await page.keyboard.press("Enter");
      await expect(box(page)).toBeVisible();
      await sendsWithoutPlace(page, server);
    } finally { await server.stop(); }
  });
});

test("with a mouse the paperclip opens the choice of files at once", async ({ admin: page }) => {
  const choosing = page.waitForEvent("filechooser");
  await clip(page).click();
  expect((await choosing).isMultiple()).toBe(true);
  await expect(page.getByRole("menu")).toHaveCount(0);
});
