import { spawn } from "node:child_process";
import { join } from "node:path";
import { confirmPassword, expect, send, test } from "./helpers.ts";

test("an MCP server from a pasted config is agreed to, asked about in chat, and used", async ({ admin: page, server, script }) => {
  const child = spawn(process.execPath, [join(import.meta.dirname, "../fixtures/mcp/current-http.ts")], { stdio: ["ignore", "pipe", "ignore"] });
  const port = await new Promise<number>((resolve) => child.stdout.once("data", (line: Buffer) => resolve((JSON.parse(line.toString()) as { port: number }).port)));
  const { writeServerSettings, readServerSettings } = await import("../../packages/core/src/storage/settings.ts");
  const { db, network } = server.core.services;
  writeServerSettings(db, { allowedPrivate: [...readServerSettings(db).allowedPrivate, `127.0.0.1:${port}`] });
  await network.apply();
  await page.goto(`http://localhost:${server.port}/#/connectors`);
  // The older address still opens the screen, and the menu leads to the new one.
  await expect(page.getByRole("heading", { name: "MCP", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("MCP - NewHarness");
  await expect(page.locator('a[href="#/mcp"]').first()).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Add an MCP server" }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByText(/import|config/i).first().click();
  // The dialog covers the messages at the top of the page, so a failure has to show inside it.
  await dialog.getByRole("textbox").first().fill("{}");
  await dialog.getByRole("button", { name: "Read it" }).click();
  await expect(dialog.getByRole("alert")).toContainText("There are no MCP servers in that file.");
  await expect(dialog.getByRole("alert")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: "test-results/connector-unreadable-config.png" });
  await expect(page.locator(".toast-error")).toHaveCount(0);
  await dialog.getByRole("textbox").first().fill(JSON.stringify({ mcpServers: { adder: { url: `http://127.0.0.1:${port}/mcp` } } }));
  await dialog.getByRole("button", { name: /read|find|next|continue/i }).first().click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("adder");
  await dialog.getByRole("button", { name: /save|add/i }).last().click();
  await confirmPassword(page);
  await expect(page.getByText("adder").first()).toBeVisible();
  await page.screenshot({ path: "test-results/connector-1.png" });
  await page.getByRole("switch", { name: /adder/i }).first().click();
  await confirmPassword(page);
  await page.getByRole("button", { name: /agree|review/i }).first().click();
  await page.locator("dialog[open]").getByRole("button", { name: /agree|allow/i }).last().click();
  await confirmPassword(page);
  await expect(page.getByText(/ready/i).first()).toBeVisible();
  await page.getByRole("link", { name: "adder", exact: true }).click();
  await page.getByRole("switch", { name: "Always load its tools" }).click();
  await expect(page.getByRole("switch", { name: "Always load its tools" })).toBeChecked();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "It is 42." } : { calls: [{ name: "call_tool", args: { name: "adder.add", arguments: { a: 40, b: 2 } } }] }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "add 40 and 2");
  await page.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("It is 42.")).toBeVisible();
  // The stored labels still say connector; the meter shows them in today's words.
  await page.getByRole("button", { name: /^Context \d+% full/ }).click();
  const meter = page.getByRole("dialog", { name: "Context", exact: true });
  for (const name of ["MCP tools", "MCP servers"]) await expect(meter.getByRole("term").filter({ hasText: new RegExp(`^${name}$`) })).toBeVisible();
  // The lists come a moment later. The names of tools in them are names, such as save_model_connection, and not this app's wording.
  await expect(meter.locator("summary").filter({ hasText: "MCP tools" }).first()).toBeVisible();
  await expect(meter.locator("dt, summary, p, h2, h3, label").filter({ hasText: /connect/i })).toHaveCount(0);
  await page.screenshot({ path: "test-results/connector-meter.png" });
  await page.keyboard.press("Escape");
  await page.goto(`http://localhost:${server.port}/#/settings/privacy`);
  // A connection is logged when it closes, so it can take a moment to appear.
  await expect(async () => { await page.reload(); await expect(page.getByRole("cell", { name: "MCP server", exact: true }).first()).toBeVisible({ timeout: 2000 }); }).toPass({ timeout: 20_000 });
  child.kill();
});
