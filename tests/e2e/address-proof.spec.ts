import type { Page } from "@playwright/test";
import { confirmPassword, expect, send, test } from "./helpers.ts";

/** A proof for one change, taken out again before the merge. */
const html = `<!doctype html><h1>A page</h1><p id=x>script did not run</p><script>document.getElementById("x").textContent="SCRIPT RAN";parent.document.title="x"</script><form action="https://evil.example"><input name=a><button>Go</button></form>`;
const text = `The **plan**.\n\n<img src="https://evil.example/a.png" onerror="alert(1)"><script>alert(1)</script><form action="https://evil.example"><input></form>\n\n![cat](https://evil.example/c.png) [bad](javascript:alert(1)) [good](https://example.org)`;

// In the owner's own panel the script of the page may run, and is stopped when it reaches for the page around it. For the stranger it must not run at all.
test.use({ hostile: true });
test("an address for anyone is made in the dialog and opens without an account", async ({ admin, page, server, script, browser }) => {
  script((r) => (r.messages.at(-1)?.role === "tool" ? { text } : JSON.stringify(r.messages).includes("make it") ? { calls: [
    { name: "panel", args: { action: "create", type: "markdown", title: "Notes", content: "# Inside the notes\n\nSome *text*." } },
    { name: "panel", args: { action: "create", type: "html", title: "Page", content: html } },
  ] } : { text }));
  const origin = new URL(admin.url()).origin;
  await send(page, "Please make it");
  await expect(page.locator(".message strong", { hasText: "plan" }).first()).toBeVisible();
  const chat = page.url();
  await page.goto(`${origin}/#/settings/server`);
  const choice = page.getByLabel("People can share copies");
  await expect(choice).toHaveValue("off");
  await choice.selectOption("address");
  await confirmPassword(page);
  await expect(page.getByText("normally only in your home network").first()).toBeVisible();
  await page.goto(chat);
  const row = page.getByRole("button", { name: /^More for / }).first();
  await row.click();
  await page.getByRole("menuitem", { name: "Share", exact: false }).first().click();
  const dialog = page.locator("dialog[open]").last();
  await dialog.getByLabel("Anyone who has the address, without an account").check();
  await expect(dialog.getByLabel("Ends after").locator("option")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Address", exact: true });
  const address = await field.inputValue();
  expect(address).toMatch(new RegExp(`^${origin}/s/[\\w-]{32}$`));
  await page.screenshot({ path: "test-results/address-dialog.png" });

  const context = await browser.newContext();
  const stranger: Page = await context.newPage();
  const outside: string[] = [];
  const errors: string[] = [];
  let dialogs = 0;
  stranger.on("pageerror", (error) => errors.push(error.message));
  stranger.on("request", (request) => { if (new URL(request.url()).origin !== origin) outside.push(request.url()); });
  stranger.on("dialog", (each) => { dialogs++; void each.dismiss(); });
  await stranger.goto(address);
  await expect(stranger.getByText("Never type a password here")).toBeVisible();
  await expect(stranger.locator("img, script, form, input")).toHaveCount(0);
  const [notes, inPage] = [stranger.frameLocator('iframe[title="Notes"]'), stranger.frameLocator('iframe[title="Page"]')];
  await stranger.locator('iframe[title="Notes"]').scrollIntoViewIfNeeded();
  await expect(notes.getByRole("heading", { name: "Inside the notes" })).toBeVisible();
  await stranger.locator('iframe[title="Page"]').scrollIntoViewIfNeeded();
  await expect(inPage.getByText("script did not run")).toBeVisible();
  await inPage.getByRole("button", { name: "Go" }).click();
  await stranger.waitForTimeout(500);
  await expect(inPage.getByText("script did not run")).toBeVisible();
  await stranger.screenshot({ path: "test-results/address-stranger.png", fullPage: true });
  expect(await context.cookies()).toEqual([]);
  expect({ outside, errors, dialogs }).toEqual({ outside: [], errors: [], dialogs: 0 });

  // The owner's browser has the app's worker, which must not put the app in place of the page.
  const own = await page.context().newPage();
  await own.goto(address);
  await expect(own.getByText("Never type a password here")).toBeVisible();
  await own.close();

  for (let i = 0; i < 61; i++) await context.request.get(address);
  expect((await context.request.get(address)).status()).toBe(429);
  expect(server.log.join("\n")).not.toContain(address.split("/s/")[1]);
  await context.close();
});
