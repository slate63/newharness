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
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "It is 42." } : { calls: [{ name: "call_tool", args: { name: "adder.add", arguments: { a: 40, b: 2 } } }] }));
  await page.goto(`http://localhost:${server.port}/#/new`);
  await expect(page.getByRole("heading", { name: "New chat" })).toBeVisible();
  await send(page, "add 40 and 2");
  await page.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("It is 42.")).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/settings/privacy`);
  // A connection is logged when it closes, so it can take a moment to appear.
  await expect(async () => { await page.reload(); await expect(page.getByRole("cell", { name: "MCP server", exact: true }).first()).toBeVisible({ timeout: 2000 }); }).toPass({ timeout: 20_000 });
  child.kill();
});
