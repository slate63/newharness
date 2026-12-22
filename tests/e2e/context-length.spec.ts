import { createServer } from "node:http";
import type { Page } from "@playwright/test";
import { readServerSettings, writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { expect, send, test } from "./helpers.ts";

/** A program that states its lengths as Ollama does, and loads a model when it is first used. Without `keeps` it unloads it again at once. */
async function program(keeps = true) {
  const lengths: Record<string, number> = { "garden:12b": 131_072, "meadow:4b": 262_144, "sprout:1b": 8192 };
  const loaded = new Map([["garden:12b", 16_384]]);
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { model = "" } = JSON.parse(body || "{}") as { model?: string };
      const json = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      switch (request.url) {
        case "/v1/models": return json({ data: Object.keys(lengths).map((id) => ({ id })) });
        case "/api/ps": return json({ models: [...loaded].map(([name, size]) => ({ name, model: name, context_length: size })) });
        case "/api/show": return json({ model_info: { "general.architecture": "plant", "plant.context_length": lengths[model] } });
        case "/v1/chat/completions": {
          if (keeps) loaded.set(model, loaded.get(model) ?? 8192);
          response.writeHead(200, { "content-type": "text/event-stream" });
          return response.end([{ choices: [{ delta: { content: "Hello from the garden." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
        }
        default: return json({ error: "not found" }, 404);
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { load: (model: string, size: number) => loaded.set(model, size), address: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

const looks = async (page: Page, name: string, show: () => Promise<void>) => {
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    // The side bar slides away on a narrow screen.
    await page.waitForTimeout(400);
    await show();
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/context-length/${name}-${width}-${colorScheme}.png` });
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize({ width: 1280, height: 900 });
};

test("the settings and the model menu say how much a model takes, and who says so", async ({ admin: page, server }) => {
  const garden = await program();
  try {
    const { services } = server.core;
    writeServerSettings(services.db, { allowedPrivate: [...readServerSettings(services.db).allowedPrivate, new URL(garden.address).host] });
    const user = services.accounts.users()[0]?.id as string;
    const add = async (name: string, kind: "openai" | "ollama", contextSize: number | null) => {
      const saved = services.connections.save(user, "shared", { name, kind, address: garden.address, enabled: true, custom: { apiPath: "", modelNames: [], contextSize, extraBody: {} } });
      await services.network.apply();
      return services.connections.refresh(user, saved.id);
    };
    // The kind is only a format here, so the program behind it has to be found out.
    const asked = await add("Garden", "openai", null);
    await add("By hand", "ollama", 24_576);
    services.connections.setRoles({ main: { connectionId: asked.id, model: "meadow:4b" } });
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    await page.reload();
    const row = (connection: string, model: string) => page.getByRole("article", { name: connection }).getByRole("listitem").filter({ hasText: model });
    await expect(row("Garden", "garden:12b")).toContainText("Context length 16k, reported by the program");
    await expect(row("Garden", "garden:12b")).toContainText("Model maximum 128k");
    await expect(row("Garden", "meadow:4b")).toContainText("Context length not known yet, so chats assume 32k and agent work 64k");
    await expect(row("Garden", "meadow:4b")).toContainText("Model maximum 256k");
    await expect(row("Garden", "sprout:1b")).toContainText("Context length not known yet, so 8k is assumed");
    await expect(row("By hand", "garden:12b")).toContainText("Context length 24k, set by hand");
    await looks(page, "settings", () => row("Garden", "meadow:4b").evaluate((element) => { element.scrollIntoView({ block: "center" }); }));

    // Loaded in the model program itself, while this page is open: it is noticed when the person comes back, without a test or a message.
    await page.waitForTimeout(10_000);
    garden.load("sprout:1b", 4096);
    await page.evaluate("dispatchEvent(new Event('focus'))");
    await expect(row("Garden", "sprout:1b")).toContainText("Context length 4k, reported by the program");

    // The first reply loads the model. The page learns the length without being reloaded.
    await page.goto(`http://localhost:${server.port}/#/`);
    const item = page.getByRole("menuitemradio", { name: /meadow:4b/ }).first();
    const open = (name: RegExp | string, text: string) => async () => { await page.getByRole("button", { name }).click(); await item.scrollIntoViewIfNeeded(); await expect(item).toContainText(text); };
    await looks(page, "menu", open(/meadow:4b/, "Context length not known yet, so chats assume 32k and agent work 64k, Model maximum 256k"));
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the garden.")).toBeVisible();
    await looks(page, "menu-after", open("Answer again with another model", "Context length 8k, reported by the program, Model maximum 256k"));
  } finally { garden.stop(); }
});

test("after an answer from another model, that one's length is shown and noticed", async ({ admin: page, server }) => {
  const garden = await program(false);
  try {
    const { services } = server.core;
    writeServerSettings(services.db, { allowedPrivate: [...readServerSettings(services.db).allowedPrivate, new URL(garden.address).host] });
    const user = services.accounts.users()[0]?.id as string;
    const { id } = services.connections.save(user, "shared", { name: "Garden", kind: "ollama", address: garden.address, enabled: true });
    await services.network.apply();
    await services.connections.refresh(user, id);
    services.connections.setRoles({ main: { connectionId: id, model: "garden:12b" } });
    await page.goto(`http://localhost:${server.port}/#/`);
    await page.reload();
    await send(page, "hello there");
    const answer = page.getByRole("article").getByText("Hello from the garden.");
    await expect(answer).toBeVisible();
    await page.getByRole("button", { name: "Answer again with another model" }).click();
    await page.getByRole("menuitemradio", { name: /meadow:4b/ }).first().click();
    const meter = page.locator(".meter");
    const panel = page.locator(".context");
    await expect(async () => {
      if (!(await panel.isVisible())) await meter.click();
      await expect(panel).toContainText("up to 262.1k", { timeout: 500 });
    }).toPass();
    await expect(panel).toContainText("~");
    // Loaded in the model program itself.
    await page.waitForTimeout(10_000);
    garden.load("meadow:4b", 4096);
    await page.evaluate("dispatchEvent(new Event('focus'))");
    await expect(panel).not.toContainText("~");
    await expect(panel).toContainText("/ 4.1k");
  } finally { garden.stop(); }
});
