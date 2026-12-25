import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import { box, expect, password, send, test } from "./helpers.ts";

// TEMPORARY: the small page in a plain browser.
test("a small chat in a browser", async ({ admin: page, server, context }) => {
  await page.setViewportSize({ width: 560, height: 520 });
  await page.goto(`http://localhost:${server.port}/?view=quick`);
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  for (const [name, width, scheme] of [["wide-light", 1280, "light"], ["wide-dark", 1280, "dark"], ["phone-light", 390, "light"], ["phone-dark", 390, "dark"], ["small-light", 560, "light"]] as const) {
    await page.setViewportSize({ width, height: 520 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `test-results/quick-${name}.png` });
  }
  await send(page, "hello [another chat](#/c/abc)");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  for (const [name, width, scheme] of [["wide-light", 1280, "light"], ["phone-dark", 390, "dark"], ["small-light", 560, "light"]] as const) {
    await page.setViewportSize({ width, height: 520 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `test-results/quick-reply-${name}.png` });
  }
  await send(page, "and again");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  // Commands about the chat are carried out, or lead to the window. The model never gets them as words.
  await send(page, "/context");
  await expect(page.getByText("Open the chat in the window to see this.")).toBeVisible();
  await send(page, "/goal write a poem");
  await expect(box(page)).toHaveValue("");
  await page.waitForTimeout(1000);
  expect(server.model.requests.some((request) => /\/context|\/goal/.test(JSON.stringify(request.messages)))).toBe(false);
  await page.reload();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  const id = await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash);
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open in the window" }).click();
  const whole = await opened;
  await expect(whole.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
  await expect(whole.locator(".sidebar")).toHaveCount(1);
  expect(whole.url()).toBe(`http://localhost:${server.port}/${id}`);
  await expect(page.getByText("What are you working on?")).toBeVisible();
  await expect(box(page)).toHaveValue("");
});

test("an item that the model makes is shown in the window, not here", async ({ admin: page, server, script }) => {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "html", title: "Item", content: "<h1>Heading</h1>" } }] }));
  await page.goto(`http://localhost:${server.port}/?view=quick`);
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await expect(page.getByText("Open the chat in the window to see this.")).toBeVisible();
  await expect(page.locator(".panel")).toHaveCount(0);
  await page.screenshot({ path: "test-results/quick-item.png" });
});

/** Another account, made the way an invitation makes one. */
async function addBob(port: number): Promise<void> {
  const ada = new TestClient(port), bob = new TestClient(port);
  await ada.signIn("signin", { username: "ada", password: "correct horse battery" });
  await ada.connect();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  expect(await bob.signIn("invitation", { code, username: "bob", password: "correct horse battery" })).toMatchObject({ state: "signed-in" });
  ada.close();
}
const everything = (page: Page) => page.evaluate(() => { const { document } = globalThis as unknown as { document: { documentElement: { outerHTML: string }; querySelectorAll(names: string): Iterable<{ value: string }> } }; return document.documentElement.outerHTML + [...document.querySelectorAll("input, textarea")].map((field) => field.value).join(" "); });
const mine = ["question of ada", "Hello from the model.", "unsent text of ada"];
test("after signing out, the small page keeps nothing for whoever comes next", async ({ admin: page, server, context }) => {
  await addBob(server.port);
  const quick = await context.newPage();
  await quick.setViewportSize({ width: 560, height: 520 });
  await quick.goto(`http://localhost:${server.port}/?view=quick`);
  await send(quick, "question of ada");
  await expect(quick.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await box(quick).fill("unsent text of ada");
  for (const each of mine) expect(await everything(quick)).toContain(each);
  // The way a person does it, in the other page.
  const cookie = (await context.cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");
  const state = async () => ((await (await fetch(`http://localhost:${server.port}/api/session`, { headers: { cookie } })).json()) as { state: string }).state;
  expect(await state()).toBe("signed-in");
  await page.goto(`http://localhost:${server.port}/#/settings`);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  // The session itself is over: the old cookie opens nothing.
  expect(await state()).toBe("signed-out");
  await expect(quick.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  for (const each of mine) expect(await everything(quick), each).not.toContain(each);
  expect(quick.url()).not.toContain("/c/");
  // Somebody else, in the small page itself.
  await quick.getByLabel(/^username/i).fill("bob");
  await quick.locator("input[type=password]").fill(password);
  await quick.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(box(quick)).toBeVisible();
  await quick.waitForTimeout(1000);
  await expect(box(quick)).toHaveValue("");
  for (const each of mine) expect(await everything(quick), each).not.toContain(each);
  expect(quick.url()).not.toContain("/c/");
});
