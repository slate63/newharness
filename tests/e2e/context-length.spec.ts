import { createServer } from "node:http";
import type { Page } from "@playwright/test";
import { readServerSettings, writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { confirmPassword, expect, send, test } from "./helpers.ts";

/** A program that states its lengths as Ollama does, and loads a model when it is first used. Without `keeps` it unloads it again at once. */
async function program(keeps = true) {
  const lengths: Record<string, number> = { "garden:12b": 131_072, "meadow:4b": 262_144, "sprout:1b": 8192 };
  const loaded = new Map([["garden:12b", 16_384]]);
  const sees = new Set(["meadow:4b"]);
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { model = "" } = JSON.parse(body || "{}") as { model?: string };
      const json = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      switch (request.url) {
        case "/v1/models": return json({ data: Object.keys(lengths).map((id) => ({ id })) });
        case "/api/ps": return json({ models: [...loaded].map(([name, size]) => ({ name, model: name, context_length: size })) });
        case "/api/show": return json({ model_info: { "general.architecture": "plant", "plant.context_length": lengths[model] }, capabilities: ["completion", ...(sees.has(model) ? ["vision"] : [])] });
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
  return { sees, load: (model: string, size: number) => loaded.set(model, size), address: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => { server.closeAllConnections(); server.close(); } };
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
    // A length that is not known is not shown, only what the model could do at most.
    await expect(row("Garden", "meadow:4b")).toContainText("Model maximum 256k");
    await expect(row("Garden", "meadow:4b")).not.toContainText(/assume|Context length/);
    await expect(row("Garden", "sprout:1b")).toContainText("Model maximum 8k");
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
    await looks(page, "menu", open(/meadow:4b/, "Model maximum 256k"));
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the garden.")).toBeVisible();
    await looks(page, "menu-after", open("Answer again with another model", "Context length 8k, reported by the program, Model maximum 256k"));

    // A length for one model alone, set by hand: it wins, and given up again the program is asked at once.
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    const meadow = row("Garden", "meadow:4b");
    const setLength = async (length: string) => {
      await meadow.getByRole("button", { name: "Adjust" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Context length, in tokens").fill(length);
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog).toBeHidden();
    };
    await setLength("50000");
    await expect(meadow).toContainText("Context length 50k, set by hand");
    await expect(meadow.getByRole("button", { name: "Check length" })).toBeHidden();
    await looks(page, "one-model-by-hand", () => meadow.evaluate((element) => { element.scrollIntoView({ block: "center" }); }));
    await setLength("");
    await expect(meadow).toContainText("Context length 8k, reported by the program");
    // Asked by a person: the answer is said in words.
    await row("Garden", "garden:12b").getByRole("button", { name: "Check length" }).click();
    await expect(page.getByText("The program says 16k.")).toBeVisible();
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

/** Answers as LM Studio 0.4 did on 2026-12-22: also to a name that it does not list, saying which model it was. */
async function lmStudio() {
  const listed = ["google/gemma-4-12b", "zai-org/glm-4.7-flash"];
  const server = createServer((request, response) => {
    request.resume();
    const json = (value: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    switch (request.url) {
      case "/v1/models": return void json({ data: listed.map((id) => ({ id, object: "model", owned_by: "organization_owner" })) });
      case "/api/v1/models": return void json({ models: listed.map((key, index) => ({ type: "llm", key, loaded_instances: index ? [] : [{ id: key, config: { context_length: 262_144 } }], max_context_length: 262_144 })) });
      case "/v1/chat/completions":
        response.writeHead(200, { "content-type": "text/event-stream" });
        return void response.end([{ choices: [{ delta: { content: "Hello from the studio." } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }].map((chunk) => `data: ${JSON.stringify({ model: listed[0], ...chunk })}\n\n`).join("") + "data: [DONE]\n\n");
      default: return void json({ error: `Unexpected endpoint or method. (${request.method} ${request.url})` });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { address: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

test("the length is found although the type was left as it was and the name is a short one", async ({ admin: page, server }) => {
  const studio = await lmStudio();
  try {
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    await page.getByRole("button", { name: "Add a connection" }).click();
    const form = page.getByRole("dialog", { name: "Add a connection" });
    await expect(form.getByLabel("Program or format")).toHaveValue("ollama");
    await form.getByLabel("Name", { exact: true }).fill("Desktop");
    await form.getByLabel("Address", { exact: true }).fill(`${studio.address}/v1`);
    await form.getByRole("switch", { name: "Allow this private address" }).click();
    await form.getByText("Custom settings", { exact: true }).click();
    await form.getByLabel("Model names").fill("gemma-4-12b");
    await form.getByRole("button", { name: "Save and test" }).click();
    // The form has a password field of its own, so wait for the question before answering it.
    await expect(page.locator("dialog[open]")).toHaveCount(2);
    await confirmPassword(page);
    await expect(form).toHaveCount(0);
    const row = (name: string) => page.getByRole("article", { name: "Desktop" }).getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    // Both are there under their whole names, so they can be told apart.
    for (const name of ["google/gemma-4-12b", "gemma-4-12b"]) await expect(row(name)).toContainText("Context length 256k, reported by the program");
    await expect(row("gemma-4-12b")).toContainText("The program calls it google/gemma-4-12b");
    await expect(row("zai-org/glm-4.7-flash")).toContainText("Model maximum");
    await expect(row("zai-org/glm-4.7-flash")).not.toContainText(/assume|Context length/);
    await expect(page.getByText("You can enter one length for all models")).toBeHidden();
    await looks(page, "short-name", () => row("gemma-4-12b").evaluate((element) => { element.scrollIntoView({ block: "center" }); }));

    await page.goto(`http://localhost:${server.port}/#/`);
    await page.getByRole("button", { name: /fake-model/ }).first().click();
    // The button says exactly which of the two was chosen.
    await page.getByRole("menuitemradio", { name: /^google\/gemma-4-12b/ }).click();
    await page.getByRole("button", { name: /google\/gemma-4-12b/ }).first().click();
    await page.getByRole("menuitemradio", { name: /^gemma-4-12b/ }).click();
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the studio.")).toBeVisible();
    await page.locator(".meter").click();
    await expect(page.locator(".context")).toContainText("/ 262.1k");
    await expect(page.locator(".context")).not.toContainText("~");
  } finally { studio.stop(); }
});

test("the settings say whether a model sees as its program does, until a person says otherwise", async ({ admin: page, server }) => {
  const garden = await program();
  try {
    const { services } = server.core;
    writeServerSettings(services.db, { allowedPrivate: [...readServerSettings(services.db).allowedPrivate, new URL(garden.address).host] });
    const user = services.accounts.users()[0]?.id as string;
    const { id } = services.connections.save(user, "shared", { name: "Garden", kind: "ollama", address: garden.address, enabled: true });
    await services.network.apply();
    await services.connections.refresh(user, id);
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    await page.reload();
    const row = (model: string) => page.getByRole("article", { name: "Garden" }).getByRole("listitem").filter({ hasText: model });
    const meadow = row("meadow:4b");
    await expect(meadow).toContainText("Images: yes");
    await expect(row("sprout:1b")).toContainText("Images: no");
    const adjust = async (change: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>) => {
      await meadow.getByRole("button", { name: "Adjust" }).click();
      const dialog = page.getByRole("dialog");
      await change(dialog);
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog).toBeHidden();
    };
    const stored = () => services.connections.get(user, id).models.find((model) => model.id === "meadow:4b");
    // Saving something else is no word about pictures.
    await adjust((dialog) => dialog.getByLabel("Context length, in tokens").fill("50000"));
    expect(stored()).toMatchObject({ contextByHand: 50_000, vision: true, visionSet: false });
    // Neither is it when the program changes its mind while the form is open.
    await adjust(async (dialog) => {
      garden.sees.delete("meadow:4b");
      await services.connections.refresh(user, id);
      services.bus.toEveryone({ type: "models.changed" });
      await expect(meadow.getByText("Images: no")).toBeAttached();
      await dialog.getByLabel("Context length, in tokens").fill("60000");
    });
    expect(stored()).toMatchObject({ contextByHand: 60_000, vision: false, visionSet: false });
    garden.sees.add("meadow:4b");
    await services.connections.refresh(user, id);
    await page.reload();
    await expect(meadow).toContainText("Images: yes");
    await adjust((dialog) => dialog.getByRole("switch", { name: "This model can see images" }).click());
    await expect(meadow).toContainText("Images: no");
    await services.connections.refresh(user, id);
    expect(stored()).toMatchObject({ vision: false, visionSet: true });
  } finally { garden.stop(); }
});
