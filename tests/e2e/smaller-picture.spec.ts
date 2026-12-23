import type { Page } from "@playwright/test";
import { pictureOf } from "../../packages/core/src/pictures/header.ts";
import { drawnPng, withNotes } from "../fixtures/pictures.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import { expect, send, test } from "./helpers.ts";
import { fits, setup, wideLetters } from "./making.ts";

const composer = (page: Page) => page.locator(".composer");
const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
const posted = (page: Page) => { const found: string[] = []; page.on("request", (request) => { if (request.url().includes("/api/picture-view")) found.push(request.url()); }); return found; };
async function attach(page: Page, ...files: { name: string; mimeType: string; buffer: Buffer }[]) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles(files);
}
const uploaded = (page: Page) => expect(composer(page)).not.toContainText("Uploading");
/** The pictures the model was sent. */
const sent = (request: FakeRequest | undefined) => (request?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content.flatMap((part) => {
  if (part.type !== "image_url") return [];
  const [head = "", data = ""] = part.image_url.url.split(",");
  return [{ type: head.replace(/^data:|;base64$/g, ""), bytes: Buffer.from(data, "base64") }];
})));

/** A photo as a phone writes it: lying on its side, with a note of how it was held and where. Held upright its top is red and its bottom blue. `noise` makes it heavy. */
async function photo(page: Page, noise = false): Promise<Buffer> {
  const base64 = await page.evaluate(async (noise) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [4032, 3024];
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    pen.fillStyle = "#d02020";
    pen.fillRect(0, 0, 2016, 3024);
    pen.fillStyle = "#2030d0";
    pen.fillRect(2016, 0, 2016, 3024);
    if (noise) for (let at = 0; at < 60_000; at++) { pen.fillStyle = `hsl(${(at * 137) % 360} 90% ${(at * 31) % 100}%)`; pen.fillRect((at * 7919) % 4032, (at * 104_729) % 3024, 14, 14); }
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, "image/jpeg", 0.9); });
    return await new Promise<string>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1] ?? ""); reader.readAsDataURL(blob as Blob); });
  }, noise);
  return withNotes(Buffer.from(base64, "base64"), 6, "GPS 52.1 21.0");
}
/** The colour of a point, given as shares of the width and height. */
const colourAt = (page: Page, { type, bytes }: { type: string; bytes: Buffer }, across: number, down: number) => page.evaluate(async ([type, data, across, down]) => {
  const image = new Image();
  image.src = `data:${type};base64,${data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
  const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
  pen.drawImage(image, 0, 0);
  return [...pen.getImageData(Math.floor(canvas.width * across), Math.floor(canvas.height * down), 1, 1).data];
}, [type, bytes.toString("base64"), across, down] as const);

async function begin(page: Page, server: Parameters<typeof setup>[1]) {
  const { ada, space, chat } = await setup(page, server);
  const id = await chat();
  await ada.call("models.updateModel", { ref: space.conversation(id).model, vision: true });
  return { id, chat };
}

test("a photo of a phone reaches the model upright and small, without the place where it was taken", async ({ admin: page, server }) => {
  await begin(page, server);
  const original = await photo(page);
  expect(original.includes("GPS")).toBe(true);
  await attach(page, { name: "photo.jpg", mimeType: "image/jpeg", buffer: original });
  await uploaded(page);
  await expect(composer(page).getByRole("listitem")).toContainText("The model sees a smaller copy, 768 × 1,024.");
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  const pictures = sent(server.model.requests.at(-1));
  expect(pictures).toHaveLength(1);
  const [copy] = pictures as [(typeof pictures)[number]];
  expect(pictureOf(copy.bytes)).toMatchObject({ mediaType: "image/png", width: 768, height: 1024 });
  expect(copy.bytes.includes("GPS")).toBe(false);
  const [top, bottom] = [await colourAt(page, copy, 0.5, 0.1), await colourAt(page, copy, 0.5, 0.9)];
  expect((top[0] as number) - (top[2] as number)).toBeGreaterThan(100);
  expect((bottom[2] as number) - (bottom[0] as number)).toBeGreaterThan(100);
  // The person sees the photo itself.
  const shown = page.getByRole("article", { name: "You" }).getByRole("img", { name: "photo.jpg" });
  await expect.poll(() => shown.evaluate((each: HTMLImageElement) => each.naturalHeight)).toBe(4032);
});

test("a heavy copy goes as a JPEG, and the message waits for it", async ({ admin: page, server }) => {
  await begin(page, server);
  let arrive = () => {};
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  const requests = posted(page);
  await page.route("**/api/picture-view?*", async (route) => { await held; await route.continue(); });
  await attach(page, { name: "photo.jpg", mimeType: "image/jpeg", buffer: await photo(page, true) });
  await expect.poll(() => requests.length).toBe(1);
  await expect(composer(page).getByRole("listitem")).toContainText("Uploading, 100%");
  await send(page, "what is this?");
  await expect(reply(page)).toHaveCount(0);
  arrive();
  await uploaded(page);
  await page.keyboard.press("Enter");
  await expect(reply(page)).toContainText("Hello from the model.");
  const [copy] = sent(server.model.requests.at(-1));
  expect(copy?.type).toBe("image/jpeg");
  expect(pictureOf(copy?.bytes ?? Buffer.alloc(0))).toMatchObject({ mediaType: "image/jpeg", width: 768, height: 1024 });
});

test("what is see-through turns white in a copy that has to be a JPEG, not black", async ({ admin: page, server }) => {
  await begin(page, server);
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1200;
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    const speckled = pen.createImageData(1200, 900);
    let value = 1;
    for (let at = 0; at < speckled.data.length; at++) { value = (value * 48_271) % 2_147_483_647; speckled.data[at] = at % 4 === 3 ? 255 : value % 256; }
    pen.putImageData(speckled, 0, 300);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  });
  await attach(page, { name: "logo.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") });
  await uploaded(page);
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  const [copy] = sent(server.model.requests.at(-1)) as [{ type: string; bytes: Buffer }];
  expect(copy.type).toBe("image/jpeg");
  for (const value of await colourAt(page, copy, 0.5, 0.1)) expect(value).toBeGreaterThan(250);
});

test("a picture that is small enough goes as it is", async ({ admin: page, server }) => {
  await begin(page, server);
  const requests = posted(page);
  const plan = drawnPng(1000, 600);
  await attach(page, { name: "plan.png", mimeType: "image/png", buffer: plan });
  await uploaded(page);
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  expect(sent(server.model.requests.at(-1)).map(({ bytes }) => bytes.equals(plan))).toEqual([true]);
  expect(requests).toEqual([]);
});

test("a browser that disturbs what is drawn sends no copy, and neither a refused copy nor a broken picture holds up the message", async ({ admin: page, server }) => {
  const { chat } = await begin(page, server);
  const original = await photo(page);
  const file = { name: "photo.jpg", mimeType: "image/jpeg", buffer: original };
  const requests = posted(page);
  await page.route("**/api/picture-view?*", (route) => route.fulfill({ status: 500, json: { problem: "No." } }));
  await attach(page, file, { name: "torn.webp", mimeType: "image/webp", buffer: Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8X"), Buffer.alloc(30, 1)]) });
  await uploaded(page);
  await expect(composer(page).getByRole("listitem").first()).toContainText("The model sees this picture.");
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  expect(sent(server.model.requests.at(-1))[0]?.bytes.equals(original)).toBe(true);
  expect(requests).toHaveLength(1);

  await page.addInitScript(() => {
    const { getImageData } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.getImageData = function (this: CanvasRenderingContext2D, ...asked: Parameters<typeof getImageData>) { const read = getImageData.apply(this, asked); read.data[0] = (read.data[0] ?? 0) ^ 1; return read; } as typeof getImageData;
  });
  await page.reload();
  await chat();
  await attach(page, file);
  await uploaded(page);
  await send(page, "what is this?");
  await expect(reply(page)).toContainText("Hello from the model.");
  expect(sent(server.model.requests.at(-1)).map(({ bytes }) => bytes.equals(original))).toEqual([true]);
  expect(requests).toHaveLength(1);
});

test("the message box holds the sentence about the copy on a narrow phone too", async ({ admin: page, server }) => {
  await begin(page, server);
  await page.setViewportSize({ width: 320, height: 720 });
  await wideLetters(page);
  const file = { name: "photo.jpg", mimeType: "image/jpeg", buffer: await photo(page) };
  await attach(page, file);
  await uploaded(page);
  await expect(composer(page)).toContainText("768 × 1,024");
  await fits(page);
});
