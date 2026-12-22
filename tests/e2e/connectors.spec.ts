import { spawn } from "node:child_process";
import { join } from "node:path";
import { startSignInConnector } from "../fixtures/mcp/oauth-http.ts";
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

test("a person chooses the permissions of a sign-in, and allows one more when the service asks for it", async ({ admin: page, server, script }) => {
  const provider = await startSignInConnector(`http://localhost:${server.port}/api/connector-return`, { scopes: ["notes.read", "notes.write", "notes.admin"], needs: (tool) => (tool === "write_note" ? "notes.write" : undefined) });
  const { writeServerSettings, readServerSettings } = await import("../../packages/core/src/storage/settings.ts");
  const { db, network } = server.core.services;
  writeServerSettings(db, { allowedPrivate: [...readServerSettings(db).allowedPrivate, new URL(provider.url).host, new URL(provider.provider).host] });
  await network.apply();
  await page.goto(`http://localhost:${server.port}/#/mcp`);
  await page.getByRole("button", { name: "Add an MCP server" }).first().click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByText("Config file").click();
  await dialog.getByRole("textbox").first().fill(JSON.stringify({ mcpServers: { notes: { url: provider.url } } }));
  await dialog.getByRole("button", { name: "Read it" }).click();
  await dialog.getByRole("button", { name: /save|add/i }).last().click();
  await confirmPassword(page);
  await page.getByRole("link", { name: "notes", exact: true }).click();
  await page.getByRole("switch", { name: "Use this MCP server" }).click();
  await confirmPassword(page);
  await page.getByRole("button", { name: "Review and agree" }).click();
  await dialog.getByRole("button", { name: "Agree and start" }).click();
  await confirmPassword(page);
  await page.getByRole("button", { name: "Review the host" }).click();
  await dialog.getByRole("button", { name: "Allow localhost" }).click();
  await confirmPassword(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const open = dialog.getByRole("button", { name: "Open the sign-in page" });
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(open).toHaveAttribute("title", "Tick at least one, or let the service decide.");
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      await page.screenshot({ path: `test-results/connector-permissions-${width}-${colorScheme}.png` });
    }
  }
  await dialog.getByRole("radio", { name: "Let the service decide" }).check();
  await expect(open).not.toHaveAttribute("aria-disabled");
  await dialog.getByRole("checkbox", { name: "notes.read" }).check();
  await expect(dialog.getByRole("radio")).not.toBeChecked();
  const [first] = await Promise.all([page.waitForEvent("popup"), open.click()]);
  await expect(first.getByRole("heading", { name: "Signed in" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  expect(provider.asked).toEqual(["notes.read"]);

  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "It was refused." } : { calls: [{ name: "call_tool", args: { name: "notes.write_note", arguments: {} } }] }));
  const address = page.url();
  await page.goto(`http://localhost:${server.port}/#/new`);
  await send(page, "write a note");
  await page.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("It was refused.")).toBeVisible();
  await page.goto(address);
  await expect(page.getByText("The service wants one more permission: notes.write.")).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      // On a narrow window the menu slides away first.
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/connector-missing-permission-${width}-${colorScheme}.png` });
    }
  }
  await page.getByRole("button", { name: "Allow it and sign in again" }).click();
  // What was used before and what is missing are ticked, and nothing else.
  for (const [name, checked] of [["notes.read", true], ["notes.write", true], ["notes.admin", false]] as const) await expect(dialog.getByRole("checkbox", { name })).toBeChecked({ checked });
  const [second] = await Promise.all([page.waitForEvent("popup"), open.click()]);
  await expect(second.getByRole("heading", { name: "Signed in" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("The service wants one more permission")).toHaveCount(0);
  expect(provider.asked).toEqual(["notes.read", "notes.read notes.write"]);
  provider.close();
});
