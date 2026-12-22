import { createServer, type IncomingMessage } from "node:http";
import type { Page } from "@playwright/test";
import { confirmPassword, expect, send, test } from "./helpers.ts";

const secret = "s3cret-header-value";
const extraBody = { chat_template_kwargs: { enable_thinking: false } };

type Seen = { method: string; path: string; headers: IncomingMessage["headers"]; body: Record<string, unknown> };

/** A small program that serves the messages format under /api/v3, and lists no models. */
async function fakeEndpoint() {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      let text = "";
      for await (const chunk of request) text += chunk;
      const path = request.url?.split("?")[0] ?? "";
      seen.push({ method: request.method ?? "", path, headers: request.headers, body: JSON.parse(text || "{}") as Record<string, unknown> });
      if (path !== "/api/v3/messages") { response.writeHead(404, { "content-type": "application/json" }).end('{"error":{"message":"no such page"}}'); return; }
      const events = [
        { type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello from the other format." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream" }).end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { seen, address: `http://127.0.0.1:${port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}

const dialog = (page: Page) => page.getByRole("dialog", { name: /^(Add a|Edit) connection$/ });
const card = (page: Page) => page.getByRole("article", { name: "My endpoint" });
const edit = async (page: Page) => { await card(page).getByRole("button", { name: "Edit" }).click(); await expect(dialog(page)).toBeVisible(); };
const save = async (page: Page) => {
  await dialog(page).getByRole("button", { name: "Save and test" }).click();
  // The form has a password field of its own, so wait for the question before answering it.
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await confirmPassword(page);
  await expect(dialog(page)).toHaveCount(0);
};

test("a custom endpoint keeps its settings, uses them, and never shows a header's value again", async ({ admin: page, server }) => {
  const endpoint = await fakeEndpoint();
  try {
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    await page.getByRole("button", { name: "Add a connection" }).click();
    const form = dialog(page);
    await form.getByLabel("Program or format").selectOption({ label: "OpenAI-compatible endpoint" });
    await expect(form.getByLabel("Address", { exact: true })).toHaveValue("http://host.docker.internal:8081");
    await form.getByLabel("Program or format").selectOption({ label: "Anthropic-compatible endpoint" });
    await expect(form.getByLabel("Address", { exact: true })).toHaveValue("http://host.docker.internal:8081");
    await expect(form.getByText(/not a company's service/)).toBeVisible();
    await form.getByLabel("Name", { exact: true }).fill("My endpoint");
    await form.getByLabel("Address", { exact: true }).fill(endpoint.address);
    await form.getByRole("switch", { name: "Allow this private address" }).click();

    // Folded until asked for.
    await expect(form.getByLabel("API path")).toBeHidden();
    await form.getByText("Custom settings", { exact: true }).click();
    await form.getByLabel("API path").fill("/api/v3");
    await form.getByLabel("Model names").fill("tiny-one\ntiny-two");
    await form.getByLabel("Window, in tokens").fill("32768");
    await form.getByLabel("Extra headers").fill(`X-Gate: ${secret}`);
    await form.getByLabel("Extra request fields").fill("[1, 2]");
    await expect(form.getByText(/must be a JSON object/)).toBeVisible();
    await expect(form.getByRole("button", { name: "Save and test" })).toHaveAttribute("aria-disabled", "true");
    await form.getByLabel("Extra request fields").fill(JSON.stringify(extraBody));
    await expect(form.getByText(/must be a JSON object/)).toHaveCount(0);
    await save(page);
    await expect(card(page).getByText("tiny-one")).toBeVisible();
    await expect(card(page).getByText("Anthropic-compatible endpoint")).toBeVisible();

    // Also after a reload, when nothing is left in the page's memory.
    await page.reload();
    await edit(page);
    await expect(form.getByLabel("API path")).toBeVisible();
    await expect(form.getByLabel("API path")).toHaveValue("/api/v3");
    await expect(form.getByLabel("Model names")).toHaveValue("tiny-one\ntiny-two");
    await expect(form.getByLabel("Window, in tokens")).toHaveValue("32768");
    expect(JSON.parse(await form.getByLabel("Extra request fields").inputValue())).toEqual(extraBody);
    await expect(form.getByLabel("Extra headers")).toHaveValue("");
    await expect(form.getByText(/Saved: X-Gate\./)).toBeVisible();
    expect(await page.content()).not.toContain(secret);

    // Saving without touching them keeps them, and a chat really uses them.
    await save(page);
    const { core } = server;
    const user = core.services.accounts.users()[0]?.id as string;
    const saved = core.services.connections.list(user).find((each) => each.name === "My endpoint");
    expect(saved).toMatchObject({ custom: { apiPath: "/api/v3", modelNames: ["tiny-one", "tiny-two"], contextSize: 32_768, extraBody }, headerNames: ["X-Gate"] });
    core.services.connections.setRoles({ main: { connectionId: saved?.id as string, model: "tiny-one" } });
    await page.goto(`http://localhost:${server.port}/#/`);
    await page.reload();
    await send(page, "hello there");
    await expect(page.getByRole("article").getByText("Hello from the other format.")).toBeVisible();
    const chat = endpoint.seen.find((each) => each.method === "POST");
    expect(chat).toMatchObject({ path: "/api/v3/messages", headers: { "x-gate": secret }, body: { model: "tiny-one", ...extraBody } });

    // Another address drops the saved headers, and the form says so before saving.
    await page.goto(`http://localhost:${server.port}/#/settings/models`);
    await edit(page);
    await form.getByLabel("Address", { exact: true }).fill("http://127.0.0.1:9");
    await expect(form.getByText(/Saved: X-Gate/)).toHaveCount(0);
    await form.getByLabel("Address", { exact: true }).fill(endpoint.address);
    await form.getByRole("switch", { name: "Remove the saved headers" }).click();
    await save(page);
    expect(core.services.connections.list(user).find((each) => each.name === "My endpoint")).toMatchObject({ headerNames: [], custom: { apiPath: "/api/v3", extraBody } });
  } finally { endpoint.stop(); }
});
