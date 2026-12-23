import type { Page } from "@playwright/test";
import { expect, send, test } from "./helpers.ts";

const row = (page: Page) => page.getByRole("navigation").getByRole("listitem").filter({ hasText: "Plan the kitchen" });
const mark = (page: Page) => row(page).getByText("Not read yet");
const toast = (page: Page) => page.getByRole("status").getByText("Plan the kitchen: The reply is ready.");
const settings = "#/settings/general";

test("a chat whose reply ended while nobody looked is marked on every page until it is opened on one", async ({ admin: page, server, script }) => {
  const { spaces, accounts, engine, bus } = server.core.services;
  const person = accounts.users()[0]?.id as string;
  const second = await page.context().newPage();
  await second.goto(`http://localhost:${server.port}/${settings}`);
  // It comes in four pieces, long enough to go elsewhere meanwhile and to be told about.
  script(() => ({ text: "It is done, and every cupboard has a place.", delayMs: 1500 }));
  await send(page, "Plan the kitchen");
  await expect(page).toHaveURL(/#\/c\//);
  const address = page.url();
  const id = decodeURIComponent(new URL(address).hash.split("/")[2] ?? "");
  spaces.get(person).storeFor(id).update(id, { title: "Plan the kitchen" });
  engine.announce(spaces.get(person), id);
  await page.goto(`http://localhost:${server.port}/${settings}`);
  await expect.poll(() => bus.looksAt(person, id)).toBe(false);
  await expect(row(second).getByText("Working")).toHaveCount(1);
  await expect(mark(second)).toHaveCount(0);
  for (const each of [page, second]) {
    await expect(mark(each)).toHaveCount(1, { timeout: 15_000 });
    await expect(row(each).getByText("Working")).toHaveCount(0);
    await expect(each).toHaveTitle("(1) Settings - NewHarness");
    await expect(each.locator("link[rel=icon]")).toHaveAttribute("href", "/icon-mark.svg");
    await expect(toast(each)).toBeVisible();
  }
  await row(second).getByRole("link").click();
  await expect(second).toHaveURL(address);
  for (const each of [page, second]) {
    await expect(mark(each)).toHaveCount(0);
    await expect(toast(each)).toHaveCount(0, { timeout: 2000 });
    await expect(each).not.toHaveTitle(/^\(/);
    await expect(each.locator("link[rel=icon]")).toHaveAttribute("href", "/icon.svg");
  }
  // What was read stays read.
  await page.reload();
  await expect(row(page)).toBeVisible();
  await expect(mark(page)).toHaveCount(0);
});

test("a reply that somebody watches to its end leaves no mark", async ({ admin: page, server }) => {
  await send(page, "Plan the kitchen");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const { spaces, accounts, engine, bus } = server.core.services;
  const person = accounts.users()[0]?.id as string;
  const id = decodeURIComponent(new URL(page.url()).hash.split("/")[2] ?? "");
  await expect.poll(() => engine.isRunning(id)).toBe(false);
  // This reply takes no time, so the page may say only now that somebody looks.
  await expect.poll(() => bus.looksAt(person, id)).toBe(true);
  await expect.poll(() => spaces.get(person).conversation(id).unread ?? false).toBe(false);
  await page.goto(`http://localhost:${server.port}/${settings}`);
  await expect(page).toHaveTitle("Settings - NewHarness");
  await expect(page.getByText("Not read yet")).toHaveCount(0);
});
