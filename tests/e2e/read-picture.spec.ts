import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { pictureOf } from "../../packages/core/src/pictures/header.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import { drawnPng } from "../fixtures/pictures.ts";
import { box, expect, send, test } from "./helpers.ts";
import { fits, setup } from "./making.ts";

const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
/** The pictures the model was sent. */
const sent = (request: FakeRequest | undefined) => (request?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content.flatMap((part) => (part.type === "image_url" ? [Buffer.from(part.image_url.url.split(",")[1] ?? "", "base64")] : []))));
const words = (request: FakeRequest | undefined) => JSON.stringify(request?.messages);

test("the assistant looks at a large picture through a copy that the open page makes, and the person sees the picture below the step", async ({ admin: page, server }) => {
  const { ada, space, chat, folderOf } = await setup(page, server);
  const id = await chat();
  await ada.call("models.updateModel", { ref: space.conversation(id).model, vision: true });
  mkdirSync(folderOf(id), { recursive: true });
  writeFileSync(join(folderOf(id), "plan.png"), drawnPng(3000, 1500));
  writeFileSync(join(folderOf(id), "chart.png"), drawnPng(1000, 600));
  let asked = false;
  server.model.script = () => {
    if (asked) return { text: "I see a plan and a chart." };
    asked = true;
    return { calls: ["plan.png", "chart.png"].map((path) => ({ name: "read", args: { path } })) };
  };
  const place = () => page.locator(".composer").boundingBox();
  const before = await place();
  const posted: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/picture-view")) posted.push(request.url()); });
  await send(page, "look at them");
  await expect(page.getByRole("article").getByText("I see a plan and a chart.")).toBeVisible();

  const pictures = sent(server.model.requests.at(-1));
  expect(pictures.map((bytes) => pictureOf(bytes))).toEqual([expect.objectContaining({ mediaType: "image/png", width: 1024, height: 512 }), expect.objectContaining({ width: 1000, height: 600 })]);
  expect(words(server.model.requests.at(-1))).toContain("plan.png is a picture, 3000 × 1500. It follows as a smaller copy, 1024 × 512.");
  // Only the one that needed it.
  expect(posted).toHaveLength(1);

  // The person sees the pictures themselves, and the message box stands where it stood.
  for (const name of ["plan.png", "chart.png"]) await expect(reply(page).getByRole("list", { name: "Files" }).getByRole("img", { name })).toBeVisible();
  await expect.poll(() => reply(page).getByRole("img", { name: "plan.png" }).evaluate((each: HTMLImageElement) => each.naturalWidth)).toBe(3000);
  await expect(box(page)).toBeVisible();
  await expect.poll(place).toEqual(before);

  for (const [width, colorScheme] of [[1280, "light"], [1280, "dark"], [390, "dark"], [390, "light"]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await fits(page);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/read-picture/${width}-${colorScheme}.png`, animations: "disabled" });
  }
});
