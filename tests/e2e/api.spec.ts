import { confirmPassword, expect, test } from "./helpers.ts";

test("an API key is made, used by a program and removed", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/api`);
  await expect(page.getByText("There are no keys yet.")).toBeVisible();
  await page.getByRole("button", { name: "Make a key" }).click();
  const form = page.getByRole("dialog", { name: "Make a key" });
  await form.getByLabel("Name").fill("Backup script");
  await form.getByLabel(/^Works until/).fill("2020-01-01");
  await expect(form.getByText("Choose today or a later day.")).toBeVisible();
  await form.getByLabel(/^Works until/).fill("2199-01-01");
  await form.getByRole("button", { name: "Make a key" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await confirmPassword(page);
  const shown = page.getByRole("dialog", { name: "Your key for Backup script" });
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
  await row.getByRole("button", { name: "Remove the key Backup script" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove the key" }).click();
  await expect(page.getByText("There are no keys yet.")).toBeVisible();
  expect((await ask("server.info", {})).status).toBe(401);
});
