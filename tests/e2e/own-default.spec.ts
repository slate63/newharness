import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

/** A second connection beside the server's main one, whose model can reason. */
async function second(server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const main = (await ada.call("models.roles", {})).main;
  const save = (more: { id?: string; enabled?: boolean } = {}) => ada.confirmed("models.saveConnection", {
    name: "Study", kind: "openai", address: `http://127.0.0.1:${server.modelPort}`, scope: "shared", enabled: true,
    custom: { apiPath: "", modelNames: ["qwen3-vl-30b-a3b-instruct-2507-q4_k_m"], contextSize: 32_768, extraBody: {} }, ...more,
  });
  const { id, models } = await save();
  const model = models.find((each) => each.id.startsWith("qwen3"))?.id as string;
  server.core.services.connections.updateModel("ada", { connectionId: id, model }, { reasoning: true });
  server.core.services.bus.toEveryone({ type: "models.changed" });
  return { ada, main, own: { connectionId: id, model }, save: (enabled: boolean) => save({ id, enabled }) };
}
const settings = (page: Page) => page.getByLabel("Model for new chats");
const effort = (page: Page) => page.getByLabel("Reasoning effort for new chats");
const picker = (page: Page) => page.locator(".composer .picker:not(.picker-effort)");
const away = (page: Page) => page.getByText("is not available.", { exact: false });
const open = async (page: Page, server: TestServer, screen: string) => { await page.goto(`http://localhost:${server.port}/#/${screen}`); await page.reload(); };

/** Light and dark, wide and narrow, also with the widest letters. Nothing may be wider than the page or lie over its neighbour. */
async function pictures(page: Page, name: string): Promise<void> {
  const size = page.viewportSize();
  for (const [width, wide] of [[1280, false], [390, false], [320, true]] as const) {
    await page.locator("html").evaluate((root, letters) => root.style.setProperty("--sans", letters), wide ? 'Verdana, "DejaVu Sans", sans-serif' : "");
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      const outside = await page.locator("main").evaluate((main) => [...main.querySelectorAll("select, .notice, .composer button, .help")].filter((each) => { const { width: own, left, right } = each.getBoundingClientRect(); return own > 0 && (left < -1 || right > innerWidth + 1); }).map((each) => each.outerHTML.slice(0, 120)));
      expect(outside, `${name} at ${width} pixels`).toEqual([]);
      await page.screenshot({ path: `test-results/own-default-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.locator("html").evaluate((root) => root.style.removeProperty("--sans"));
  if (size) await page.setViewportSize(size);
}

test("a model and an effort chosen in the settings begin new chats and new agent work", async ({ admin: page, server }) => {
  const { ada, own } = await second(server);
  await open(page, server, "settings/general");
  await expect(settings(page).locator("option:checked")).toHaveText("The server's main model");
  await expect(effort(page).locator("option:checked")).toHaveText("Medium, as usual");
  await settings(page).selectOption({ label: own.model });
  await expect.poll(async () => (await ada.call("settings.get", {})).newChat.model).toEqual(own);
  await effort(page).selectOption({ label: "High" });
  await expect.poll(async () => (await ada.call("settings.get", {})).newChat).toEqual({ model: own, effort: "high" });
  await effort(page).scrollIntoViewIfNeeded();
  await pictures(page, "settings");

  await open(page, server, "agent");
  await expect(picker(page)).toHaveAccessibleName(`Model: ${own.model}`);
  await expect(page.getByRole("button", { name: "Reasoning: High" })).toBeVisible();
  await open(page, server, "");
  await expect(picker(page)).toHaveAccessibleName(`Model: ${own.model}`);
  await expect(page.getByRole("button", { name: "Reasoning: High" })).toBeVisible();
  await expect(away(page)).toHaveCount(0);
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.", { exact: true })).toBeVisible();
  expect((await ada.call("conversations.list", {}))[0]).toMatchObject({ model: own, effort: "high" });

  // One right after the other, before the server has answered: neither undoes the other.
  await open(page, server, "settings/general");
  await expect(effort(page).locator("option:checked")).toHaveText("High");
  await page.evaluate(async ([first, second]) => {
    for (const [label, value] of [[first, ""], [second, "low"]] as const) {
      const select = [...document.querySelectorAll("select")].find((each) => each.labels[0]?.textContent === label) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    }
  }, ["Model for new chats", "Reasoning effort for new chats"] as const);
  await expect.poll(async () => (await ada.call("settings.get", {})).newChat).toEqual({ model: null, effort: "low" });

  // Back to what counts for everyone.
  await open(page, server, "settings/general");
  await settings(page).selectOption({ label: "The server's main model" });
  await effort(page).selectOption({ label: "Medium, as usual" });
  await expect.poll(async () => (await ada.call("settings.get", {})).newChat).toEqual({ model: null, effort: null });
});

test("a model that is not there any more stops nothing, and the page says which one is used instead", async ({ admin: page, server }) => {
  const { ada, main, own, save } = await second(server);
  await ada.call("settings.update", { newChat: { model: own, effort: null } });
  await save(false);
  const said = `Your model for new chats, ${own.model}, is not available. fake-model on `;
  for (const screen of ["agent", ""]) {
    await open(page, server, screen);
    await expect(page.locator("main").getByText(said, { exact: false })).toContainText("is used instead.");
    await expect(picker(page)).toHaveAccessibleName("Model: fake-model");
    await pictures(page, screen || "chat");
  }
  // Who picks one here is not told about another.
  await picker(page).click();
  await page.getByRole("menuitemradio", { name: /^fake-model/ }).first().click();
  await expect(away(page)).toHaveCount(0);
  await open(page, server, "");
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.", { exact: true })).toBeVisible();
  expect((await ada.call("conversations.list", {}))[0]).toMatchObject({ model: main });

  await open(page, server, "settings/general");
  await expect(settings(page).locator("option:checked")).toHaveText(`${own.model} (not available)`);
  await expect(page.locator("main").getByText(said, { exact: false })).toBeVisible();
  await settings(page).scrollIntoViewIfNeeded();
  await pictures(page, "settings-away");
  // Back again, it counts without being chosen anew, and the open page follows.
  await open(page, server, "");
  await expect(away(page)).toBeVisible();
  await save(true);
  await expect(picker(page)).toHaveAccessibleName(`Model: ${own.model}`);
  await expect(away(page)).toHaveCount(0);
  await expect(box(page)).toBeVisible();

  // The main model itself, chosen and then hidden, still counts for everyone. It does not take its own place.
  await ada.call("settings.update", { newChat: { model: main, effort: null } });
  await ada.call("models.updateModel", { ref: main as NonNullable<typeof main>, hidden: true });
  await open(page, server, "");
  await expect(picker(page)).toHaveAccessibleName("Model: fake-model");
  await expect(away(page)).toHaveCount(0);
});
