import type { Page } from "@playwright/test";
import { startTestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, send, test } from "./helpers.ts";

const connect = async (page: Page, address: string) => {
  const form = page.getByRole("dialog", { name: "Add a connection" });
  await form.getByLabel("Address", { exact: true }).fill(address);
  await form.getByRole("switch", { name: "Allow this private address" }).click();
  await form.getByRole("button", { name: "Save and test" }).click();
  // The form has a password field of its own, so wait for the question before answering it.
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await confirmPassword(page);
  await expect(form).toHaveCount(0);
};

test("a server without a model offers one way to add one, and then chats", async ({ page }) => {
  const server = await startTestServer({ script: () => ({ text: "Hello from the model." }), env: { NH_MODEL_ADDRESS: "" } });
  try {
    await page.goto(`http://localhost:${server.port}/`);
    await page.getByLabel(/setup code/i).fill(server.setupCode());
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Add a model" })).toBeVisible();
    await expect(page.locator("main").getByRole("listitem").filter({ hasText: "Install a model program" })).toBeVisible();
    await page.getByRole("button", { name: "Enter its address" }).click();
    await connect(page, `http://127.0.0.1:${server.modelPort}`);
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    // The page was already open when the model was added.
    await expect(page.getByText("The model is not ready.")).toHaveCount(0);
  } finally { await server.stop(); }
});

test("a conversation whose model is gone keeps its history and says what is missing", async ({ admin: page, server }) => {
  await send(page, "hello there");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  const conversation = page.url();
  await page.goto(`http://localhost:${server.port}/#/settings/models`);
  const card = page.getByRole("article").first();
  await card.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete this connection?" }).getByRole("button", { name: "Delete" }).click();
  await confirmPassword(page);
  await expect(page.getByText(/There are no connections yet/)).toBeVisible();
  await page.goto(conversation);
  await page.reload();
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(page.getByText(/No model is connected/)).toBeVisible();
  await page.getByRole("link", { name: "Add one in Settings" }).click();
  await page.getByRole("button", { name: "Add a connection" }).click();
  await connect(page, `http://127.0.0.1:${server.modelPort}`);
  await page.goto(conversation);
  await expect(page.getByText(/No model is connected/)).toHaveCount(0);
  // Its text went to a machine that was removed, so going on with another one is a choice, not something that just happens.
  await page.getByRole("button", { name: "Answer again with another model" }).click();
  await page.getByRole("menuitemradio").first().click();
  await expect(page.getByLabel("Version 2 of 2")).toBeVisible();
  await send(page, "and again");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toHaveCount(2);
});

test("a conversation from an earlier version says where it goes on before anything is sent", async ({ admin: page, server }) => {
  await send(page, "hello there");
  const answers = page.getByRole("article").getByText("Hello from the model.");
  await expect(answers).toBeVisible();
  const conversation = page.url();
  await page.goto(`http://localhost:${server.port}/#/settings/models`);
  const { db, spaces, accounts } = server.core.services;
  const { db: own } = spaces.get(accounts.users()[0]?.id ?? "");
  for (const table of ["conversations", "events"]) {
    for (const row of own.all(`SELECT id, body FROM ${table}`)) {
      const body = JSON.parse(String(row.body)) as { model?: unknown };
      if (typeof body.model === "object") own.run(`UPDATE ${table} SET body = ? WHERE id = ?`, JSON.stringify({ ...body, model: { connectionId: "bundled", model: "alpha.gguf" } }), String(row.id));
    }
  }
  // An update comes with a new start, after which nothing is remembered from before.
  spaces.close();
  await page.goto(conversation);
  await page.reload();
  const notice = page.getByText(/From your next message, fake-model on 127\.0\.0\.1 answers instead/);
  await expect(notice).toBeVisible();
  await send(page, "and again");
  await expect(answers).toHaveCount(2);
  await expect(notice).toHaveCount(0);
  await expect(page.getByText("Answered by fake-model from here on")).toBeVisible();
  // The connection works, and the page was open while it was found.
  await expect(page.getByText("The model is not ready.")).toHaveCount(0);

  const [row] = db.all("SELECT id, body FROM connections");
  db.run("UPDATE connections SET body = ? WHERE id = ?", JSON.stringify({ ...(JSON.parse(String(row?.body)) as object), enabled: false }), String(row?.id));
  await page.reload();
  await expect(page.getByText("The model is not ready.")).toBeVisible();
});
