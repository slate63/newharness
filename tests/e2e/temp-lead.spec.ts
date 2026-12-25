import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, test } from "./helpers.ts";

const config = JSON.stringify({ mcpServers: {
  tickets: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }, tables: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres"] }, far: { url: "https://far.example/mcp" },
} });
const device = (server: TestServer, user: string, id: string, abilities: string, shared = 0) => server.core.services.db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at, shared) VALUES (?, ?, 'runner', ?, ?, '', '', ?, '', '', ?)", id, user, id, id, abilities, shared);
const without = (server: TestServer) => { server.core.services.sandbox = () => ({ available: false, reason: "The kernel does not allow it." }); };
const program = (args: string[]) => ({ type: "program" as const, command: "npx", args, environment: {}, secretEnvironment: [] });
const shots = async (page: Page, name: string) => {
  for (const [width, height] of [[1280, 900], [390, 844]] as const) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    const place = page.getByRole("region", { name: "Where it runs" }).last();
    if (await place.count()) await place.scrollIntoViewIfNeeded();
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    await page.screenshot({ path: `lead-pictures/${name}-${width}-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
};
const open = async (page: Page, server: TestServer, path: string) => { await page.goto(`http://localhost:${server.port}/#/${path}`); await page.reload(); };
const read = async (page: Page, server: TestServer) => {
  await open(page, server, "connectors");
  await page.getByRole("button", { name: "Add an MCP server" }).click();
  await page.getByRole("button", { name: "Config file" }).click();
  await page.getByLabel("Or paste the JSON").fill(config);
  await page.getByRole("button", { name: "Read it" }).click();
  await expect(page.getByText("3 MCP servers found")).toBeVisible();
};
const place = (page: Page, name: string) => page.getByRole("article", { name }).getByRole("region", { name: "Where it runs" });

test("lead: an administrator without a computer, then with one, by keyboard", async ({ admin: page, server }) => {
  test.setTimeout(120_000);
  without(server);
  const user = String(server.core.services.db.get("SELECT id FROM users WHERE username = 'ada'")?.id);
  await read(page, server);
  await expect(place(page, "tables")).toHaveText("Programs cannot run on this server. It can run on another computer.Set up a computer");
  await expect(place(page, "tickets")).toHaveText("It can run on another computer.Set up a computer");
  await expect(place(page, "far")).toHaveCount(0);
  const [first, second] = [await page.getByRole("article", { name: "tickets" }).getByText("can be connected without a program").boundingBox(), await place(page, "tickets").boundingBox()];
  expect(first?.y ?? 0).toBeLessThan(second?.y ?? 0);
  await shots(page, "1-config-no-computer");
  await place(page, "tables").getByRole("link", { name: "Set up a computer" }).press("Enter");
  await expect(page.getByRole("button", { name: "Add a runner" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  device(server, user, "old", '["commands"]');
  device(server, user, "desk", '["commands","programs"]');
  await read(page, server);
  await expect(place(page, "tickets").getByText("without a program")).toHaveCount(0);
  const button = place(page, "tables").getByRole("button", { name: "Choose a computer" });
  await expect(place(page, "tickets").getByRole("button", { name: "Choose a computer" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Set up a computer" })).toHaveCount(0);
  console.log(await place(page, "tables").ariaSnapshot());
  await shots(page, "2-config-computer");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio")).toHaveText(["This server", /^desk/]);
  await expect(page.getByRole("menuitemradio", { name: "This server" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await expect(page.getByRole("dialog", { name: "Add an MCP server" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: "This server" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(place(page, "tables").getByRole("button", { name: "Where it runs: desk" })).toBeFocused();
  console.log(await place(page, "tables").ariaSnapshot());
  await shots(page, "3-config-chosen");
  await page.getByRole("checkbox", { name: "Save far" }).uncheck();
  await page.getByRole("button", { name: "Save 2 MCP servers" }).click();
  const all = () => server.core.services.connectors.list(user);
  await confirmPassword(page);
  // Each of them asks for the password.
  await expect.poll(() => all().some(({ name }) => name === "tickets")).toBe(true);
  await expect(page.locator("dialog input[type=password]")).toHaveValue("");
  await confirmPassword(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => all().find(({ name }) => name === "tables")?.runsOn).toBe("desk");
  expect(all().find(({ name }) => name === "tickets")?.runsOn).toBe("server");

  await open(page, server, `connectors/${all().find(({ name }) => name === "tickets")?.id}`);
  const own = page.getByRole("region", { name: "Where it runs" });
  await expect(own).toContainText("Programs cannot run on this server. It can run on another computer.");
  await shots(page, "4-page-computer");
  await own.getByRole("button", { name: "Choose a computer" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: "This server" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(own.getByRole("button", { name: "Where it runs: desk" })).toBeFocused();
  await expect(own).not.toContainText("Programs cannot run");
  await expect.poll(() => all().find(({ name }) => name === "tickets")?.runsOn).toBe("desk");
  await shots(page, "5-page-chosen");
});

test("lead: a command that is typed", async ({ admin: page, server }) => {
  without(server);
  const user = String(server.core.services.db.get("SELECT id FROM users WHERE username = 'ada'")?.id);
  device(server, user, "desk", '["programs"]');
  await open(page, server, "connectors");
  await page.getByRole("button", { name: "Add an MCP server" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Address", exact: true }).click();
  await expect(dialog.getByText("another computer")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Program", exact: true }).click();
  await dialog.getByLabel("Name", { exact: true }).first().fill("pages");
  await dialog.getByLabel("Command", { exact: true }).fill("uvx");
  await dialog.getByLabel("Arguments").fill("mcp-server-fetch");
  const here = dialog.getByRole("region", { name: "Where it runs" });
  await here.getByRole("button", { name: "Choose a computer" }).click();
  await page.getByRole("menuitemradio", { name: /^desk/ }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText("NewHarness can open and search web pages itself")).toBeVisible();
  const [first, second] = [await dialog.getByText("can open and search web pages itself").boundingBox(), await here.boundingBox()];
  expect(first?.y ?? 0).toBeLessThan(second?.y ?? 0);
  await shots(page, "6-typed");
  await dialog.getByRole("button", { name: "Save it anyway" }).click();
  await confirmPassword(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => server.core.services.connectors.list(user).find(({ name }) => name === "pages")?.runsOn).toBe("desk");
});

test("lead: a member, and what runs on the server only", async ({ admin: page, server, browser }) => {
  test.setTimeout(120_000);
  without(server);
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code: (await ada.confirmed("users.invite", { role: "member" })).code, username: "bob", password });
  await bob.connect();
  const { connectors } = server.core.services;
  const adaId = (await ada.call("server.info", {})).user.id, bobId = (await bob.call("server.info", {})).user.id;
  const keyed = await ada.confirmed("connectors.save", { name: "keyed", scope: "shared", sharedCredential: true, transport: program(["a"]) });
  const open1 = await ada.confirmed("connectors.save", { name: "open", scope: "shared", transport: program(["b"]) });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const his = await context.newPage();
  await his.goto(`http://localhost:${server.port}/`);
  await his.getByLabel(/^username/i).fill("bob");
  await his.locator("input[type=password]").first().fill(password);
  await his.keyboard.press("Enter");
  await expect(his.getByRole("textbox", { name: "Message" })).toBeVisible();
  const where = his.getByRole("region", { name: "Where it runs" });
  await open(his, server, `connectors/${open1.id}`);
  await expect(where).toContainText("It can run on another computer. You cannot add computers on this server. The administrator decides who may.");
  await expect(where.getByRole("link").or(where.getByRole("button"))).toHaveCount(0);
  await shots(his, "7-member");
  await read(his, server);
  await expect(place(his, "tables")).toContainText("The administrator decides who may.");
  await expect(his.getByRole("dialog").getByRole("link", { name: "Set up a computer" })).toHaveCount(0);
  await expect(his.getByRole("dialog").getByRole("button", { name: "Choose a computer" })).toHaveCount(0);
  await shots(his, "8-member-config");
  await ada.confirmed("server.updateSettings", { computers: "everyone" });
  await open(his, server, `connectors/${open1.id}`);
  await expect(where.getByRole("link", { name: "Set up a computer" })).toBeVisible();
  await ada.confirmed("server.updateSettings", { computers: "administrators" });
  device(server, adaId, "shared desk", '["programs"]', 1);
  await open(his, server, `connectors/${open1.id}`);
  await expect(where.getByRole("button", { name: "Choose a computer" })).toBeVisible();
  // The administrator's key stays on the server: a member is not led, the administrator is.
  await open(his, server, `connectors/${keyed.id}`);
  await expect(his.getByRole("region", { name: "What it may do" })).toBeVisible();
  await expect(where).toHaveCount(0);
  await expect(his.getByText("another computer")).toHaveCount(0);
  await open(page, server, `connectors/${keyed.id}`);
  await expect(page.getByRole("button", { name: "Choose a computer" })).toBeVisible();
  for (const kind of ["workspace", "plugin"] as const) {
    const { id } = await connectors.save(adaId, { name: `from-${kind}`, scope: "personal", transport: program(["c"]), source: { kind, id: "x", key: "x", shown: "npx c" } } as Parameters<typeof connectors.save>[1]);
    await open(page, server, `connectors/${id}`);
    await expect(page.getByRole("region", { name: "What it may do" })).toBeVisible();
    await expect(page.getByText("another computer")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Where it runs" })).toHaveCount(0);
  }
  expect(bobId).not.toBe(adaId);
  await context.close();
  ada.close(); bob.close();
});

test("lead: nothing of it on a server that runs programs", async ({ admin: page, server }) => {
  server.core.services.sandbox = () => ({ available: true });
  const user = String(server.core.services.db.get("SELECT id FROM users WHERE username = 'ada'")?.id);
  const saved = await server.core.services.connectors.save(user, { name: "here", scope: "personal", transport: program(["c"]) });
  await read(page, server);
  await expect(page.getByText("another computer")).toHaveCount(0);
  await expect(page.getByText("without a program")).toHaveCount(0);
  await open(page, server, `connectors/${saved.id}`);
  await expect(page.getByRole("region", { name: "What it may do" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Where it runs" })).toHaveCount(0);
  device(server, user, "desk", '["programs"]');
  await read(page, server);
  await expect(page.getByText("another computer")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Choose a computer" })).toHaveCount(0);
  await open(page, server, `connectors/${saved.id}`);
  await expect(page.getByRole("button", { name: "Where it runs: This server" })).toBeVisible();
  await expect(page.getByText("Programs cannot run")).toHaveCount(0);
  await shots(page, "9-sandbox");
});
