import { confirmPassword, expect, test } from "./helpers.ts";

/** Long enough to fill the headings of the dialogs that carry it. */
const name = `Backup script ${"x".repeat(60)}`;

test("an API key is made, used by a program and removed", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  await expect(page.getByText("There are no keys yet.")).toBeVisible();
  await page.getByRole("button", { name: "Make a key" }).click();
  const form = page.getByRole("dialog", { name: "Make a key" });
  await expect(form.getByLabel("Name")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  await form.getByLabel("Name").fill(name);
  await form.getByLabel(/^Works until/).fill("2020-01-01");
  await expect(form.getByText("Choose today or a later day.")).toBeVisible();
  await form.getByLabel(/^Works until/).fill("2199-01-01");
  await form.getByLabel("Name").press("Enter");
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await confirmPassword(page);
  const shown = page.getByRole("dialog", { name: `Your key for ${name}` });
  // One more Enter than needed must not close the only view of the key.
  await expect(shown.getByRole("button", { name: "Copy the key" })).toBeFocused();
  expect((await shown.getByRole("button", { name: "Close" }).boundingBox())?.width).toBeGreaterThan(30);
  const key = (await shown.locator("code").textContent()) as string;
  await shown.getByRole("button", { name: "I have it" }).click();

  // Outside the browser, with nothing but the key.
  const ask = async (method: string, params: object) => { const reply = await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params }) }); return { status: reply.status, body: await reply.json() as { result?: { user?: { username: string } } } }; };
  expect(await ask("server.info", {})).toMatchObject({ status: 200, body: { result: { user: { username: "ada" } } } });
  expect((await ask("projects.create", { name: "x" })).status).toBe(403);

  await page.reload();
  const row = page.getByRole("listitem").filter({ hasText: "Backup script" });
  await expect(row).toContainText("Reading only");
  await expect(row).toContainText("Last used Today");
  await expect(page.locator("body")).not.toContainText(key);
  await row.getByRole("button", { name: `Remove the key ${name}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove the key" }).click();
  await expect(page.getByText("There are no keys yet.")).toBeVisible();
  await expect(page.getByText(`The key ${name} is removed.`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Make a key" })).toBeFocused();
  expect((await ask("server.info", {})).status).toBe(401);
});
