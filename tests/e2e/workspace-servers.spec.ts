import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { startCounted } from "../fixtures/mcp/counted.ts";
import type { TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, test } from "./helpers.ts";

const reason = "This computer cannot confine programs.";
/** Whether programs can run is a matter of the computer, so the test says it. */
const sandboxIs = (server: TestServer, available: boolean): void => { server.core.services.sandbox = () => (available ? { available } : { available, reason }); };

/** A workspace as it is after a clone: with a file that names MCP servers, and not trusted. */
async function brought(page: Page, server: TestServer, servers: object) {
  const { accounts, spaces, workspaceManager: manager } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const { id } = await manager.createScratch(space, "website");
  const file = join(manager.folder(space, id), ".mcp.json");
  const write = (text: object | string) => writeFileSync(file, typeof text === "string" ? text : JSON.stringify({ mcpServers: text }));
  write(servers);
  const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", id) as { body: string };
  space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), kind: "upload", trusted: false }), id);
  const open = async () => { await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`); await page.reload(); };
  const saved = (connectorId: string) => JSON.parse(server.core.services.secrets.get(space.id, `connector:${connectorId}:values`) ?? "{}") as Record<string, string>;
  const only = () => server.core.services.connectors.ofWorkspace(space.id, id)[0]?.id as string;
  return { id, space, write, open, saved, only };
}
const part = (page: Page) => page.getByRole("region", { name: "MCP servers in this workspace" });
const row = (page: Page, name: string) => part(page).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });

/** The question for the password lies above the dialog that caused it, which can have secret fields of its own. */
const confirmAbove = async (page: Page) => { await expect(page.locator("dialog[open]")).toHaveCount(2); await confirmPassword(page); };

async function counted(server: TestServer) {
  const mcp = await startCounted("the garden");
  const { readServerSettings, writeServerSettings } = await import("../../packages/core/src/storage/settings.ts");
  const { db, network } = server.core.services;
  writeServerSettings(db, { allowedPrivate: [...readServerSettings(db).allowedPrivate, new URL(mcp.url).host] });
  await network.apply();
  return mcp;
}

test("a workspace's MCP server is offered after trust, added with its value and the password, and looked at again after a change", async ({ admin: page, server }) => {
  const mcp = await counted(server);
  const work = await brought(page, server, { db: { url: mcp.url, headers: { Authorization: "Bearer ${TOKEN}" } } });
  await work.open();
  const question = page.getByRole("region", { name: "Do you trust what is in this workspace?" });
  await expect(question).toContainText("Until you trust it, its AGENTS.md and its MCP server file are not read. Trusting it starts no new server. Trust it only if you know who wrote them: the assistant follows them like instructions from you.");
  await expect(question).toContainText(".mcp.json");
  await expect(part(page)).toHaveCount(0);
  await question.getByRole("button", { name: "Trust this workspace" }).click();
  await expect(page.getByTitle("Its instruction files are read when work starts here. Its MCP servers are offered below.")).toHaveText("Trusted");

  await expect(part(page)).toContainText("From its file .mcp.json. None of them runs until you add it.");
  const db = row(page, "db");
  await expect(db).toContainText(`Remote ${mcp.url}`);
  await expect(db).toContainText("Header Authorization: you give this");
  await db.getByRole("button", { name: "Add db" }).click();
  const add = dialog(page, "Add db");
  await expect(add).toContainText(`Remote ${mcp.url}`);
  const agree = add.getByRole("button", { name: "Add", exact: true });
  await expect(agree).toHaveAccessibleDescription("Fill in TOKEN first.");
  await add.getByLabel("TOKEN").fill("zanzibar-0");
  expect(mcp.requests()).toBe(0);
  await agree.click();
  await confirmAbove(page);
  await expect(add).toHaveCount(0);
  await expect(db).toContainText("Added");
  await expect(db).toContainText("Ready");
  await expect(db.getByRole("button", { name: "Add db" })).toHaveCount(0);
  expect(work.saved(work.only())).toEqual({ TOKEN: "zanzibar-0" });

  // Another entry in the file is another thing to agree to. The page notices when somebody comes back to it.
  work.write({ db: { url: mcp.url, headers: { Authorization: "Bearer ${TOKEN}", "X-Level": "3", "X-Token": "zanzibar-1" } } });
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await expect(db).toContainText("db changed in this workspace. Look at it before it is used again.");
  await expect(db.getByLabel("Before", { exact: true })).not.toContainText("X-Level");
  await expect(db.getByLabel("Now", { exact: true })).toContainText("Header X-Level: 3");
  await expect(db.getByLabel("Now", { exact: true })).toContainText("Header X-Token: a value from the file");
  await db.getByRole("button", { name: "Add db" }).click();
  // What was given before is still there, so it is not asked for again.
  await expect(add).toContainText("TOKEN");
  await expect(add).toContainText("Saved");
  await expect(add.getByLabel("X-Token")).toHaveAccessibleDescription("Leave it empty to use the value from the file, also if you gave one of your own before. If the file holds none, your own stays.");
  await add.getByLabel("X-Token").fill("mine");
  await agree.click();
  await confirmAbove(page);
  await expect(add).toHaveCount(0);
  await expect(db).toContainText("Added");
  expect(work.saved(work.only())).toEqual({ TOKEN: "zanzibar-0", "X-Token": "mine" });

  work.write({ db: { url: mcp.url, headers: { Authorization: "Bearer ${TOKEN}", "X-Level": "3", "X-Token": "zanzibar-2" } } });
  await work.open();
  await expect(db).toContainText("Something changed that is not shown here: a value that looks secret, or a setting NewHarness does not use.");
  await expect(db.getByLabel("Before", { exact: true })).toHaveCount(0);
  expect(await page.content()).not.toContain("zanzibar");
  mcp.close();
});

test("not now folds an entry until it changes, and an entry that changes under the dialog is not added", async ({ admin: page, server }) => {
  const work = await brought(page, server, { tickets: { url: "https://tickets.example/mcp" }, notes: { url: "https://notes.example/mcp" } });
  await work.open();
  await page.getByRole("button", { name: "Trust this workspace" }).click();
  await row(page, "tickets").getByRole("button", { name: "Not now: tickets" }).click();
  const folded = part(page).getByText("Not now (1)");
  await expect(folded).toBeVisible();
  await expect(page.getByRole("heading", { name: "tickets", exact: true })).toBeHidden();
  await folded.click();
  await expect(row(page, "tickets").getByRole("button", { name: "Add tickets" })).toBeVisible();

  await row(page, "notes").getByRole("button", { name: "Add notes" }).click();
  work.write({ tickets: { url: "https://tickets.example/other" }, notes: { url: "https://notes.example/other" } });
  await dialog(page, "Add notes").getByRole("button", { name: "Add", exact: true }).click();
  await confirmAbove(page);
  await expect(page.getByText("notes changed in this workspace. Look at it before you add it.")).toBeVisible();
  await expect(dialog(page, "Add notes")).toHaveCount(0);
  await expect(row(page, "notes")).toContainText("https://notes.example/other");
  await expect(part(page).getByText("Not now (1)")).toHaveCount(0);
  await expect(row(page, "tickets")).toContainText("https://tickets.example/other");

  work.write('{\n"mcpServers": {"a": }\n}');
  await work.open();
  await expect(part(page)).toContainText(".mcp.json is not valid JSON (line 2).");
});

test("what cannot be added says why and has no button", async ({ admin: page, server }) => {
  sandboxIs(server, true);
  const work = await brought(page, server, { local: { command: "node", args: ["tools/server.js"] }, pack: { command: "npx", args: ["-y", "db-server"] }, empty: {} });
  await work.open();
  await page.getByRole("button", { name: "Trust this workspace" }).click();
  await expect(row(page, "local")).toContainText("Program node tools/server.js");
  await expect(row(page, "local")).toContainText("It runs a file from this workspace, which the assistant can change. Add it yourself on the MCP screen if you want that.");
  await expect(row(page, "local").getByRole("button")).toHaveCount(0);
  await expect(row(page, "empty")).toContainText("It has neither a command nor an address.");
  await expect(row(page, "empty").getByRole("button")).toHaveCount(0);
  await expect(row(page, "pack")).toContainText("It can read and change this workspace's files.");
  await expect(row(page, "pack").getByRole("button", { name: "Add pack" })).toBeVisible();
  sandboxIs(server, false);
  await work.open();
  await expect(row(page, "pack")).toContainText(`Programs cannot run on this server: ${reason}`);
  await expect(row(page, "pack").getByRole("button")).toHaveCount(0);
});

test("an added server that is blocked later is not said to have changed, and is called what its sentences call it", async ({ admin: page, server }) => {
  const mcp = await counted(server);
  const work = await brought(page, server, { "@team/db": { url: mcp.url } });
  await work.open();
  await page.getByRole("button", { name: "Trust this workspace" }).click();
  await row(page, "team-db").getByRole("button", { name: "Add team-db" }).click();
  await dialog(page, "Add team-db").getByRole("button", { name: "Add", exact: true }).click();
  await confirmAbove(page);
  await expect(row(page, "team-db")).toContainText("Added");

  // The same program as before, which only the computer cannot run any more.
  sandboxIs(server, true);
  work.write({ "@team/db": { command: "npx", args: ["-y", "db-server"] } });
  const { connectors } = server.core.services;
  const id = work.only();
  const transport = { type: "program" as const, command: "npx", args: ["-y", "db-server"], environment: {}, secretEnvironment: [] };
  await connectors.save(work.space.id, { id, name: "team-db", scope: "personal", transport, source: { kind: "workspace", id: work.id, key: "@team/db", shown: "Program npx -y db-server" } });
  sandboxIs(server, false);
  await work.open();
  await expect(row(page, "team-db")).toContainText(`Programs cannot run on this server: ${reason}`);
  await expect(row(page, "team-db")).toContainText("Program npx -y db-server");
  await expect(row(page, "team-db")).not.toContainText("Something changed");

  work.write({});
  await work.open();
  await expect(row(page, "team-db")).toContainText("team-db is no longer in this workspace's file.");
  mcp.close();
});

test("the MCP screen names the workspace of a server, links to it, and leaves its definition alone", async ({ admin: page, server }) => {
  const mcp = await counted(server);
  const work = await brought(page, server, { db: { url: mcp.url } });
  await work.open();
  await page.getByRole("button", { name: "Trust this workspace" }).click();
  await row(page, "db").getByRole("button", { name: "Add db" }).click();
  await dialog(page, "Add db").getByRole("button", { name: "Add", exact: true }).click();
  await confirmAbove(page);
  await expect(row(page, "db")).toContainText("Ready");
  // One of the person's own with the same name keeps it, and the workspace's gives way.
  const { connectors } = server.core.services;
  await connectors.save(work.space.id, { name: "db", scope: "personal", transport: { type: "remote", url: mcp.url, headers: {}, secretHeaders: [], clientId: "" } });

  await page.goto(`http://localhost:${server.port}/#/connectors`);
  await page.reload();
  await expect(page.getByRole("link", { name: "In the workspace website" })).toHaveAttribute("href", `#/workspaces/${work.id}`);
  await page.goto(`http://localhost:${server.port}/#/connectors/${work.only()}`);
  await expect(page.getByRole("link", { name: "In the workspace website" })).toBeVisible();
  await expect(page.getByText("/db-project:daily")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Always load its tools" })).toHaveCount(0);

  work.write({});
  await page.getByRole("link", { name: "In the workspace website" }).click();
  await expect(row(page, "db")).toContainText("db is no longer in this workspace's file.");
  await row(page, "db").getByRole("button", { name: "Remove db" }).click();
  await dialog(page, "Delete db?").getByRole("button", { name: "Remove" }).click();
  await confirmAbove(page);
  await expect(part(page)).toHaveCount(0);
  expect(connectors.ofWorkspace(work.space.id, work.id)).toEqual([]);
  mcp.close();
});

test("a wide command fits a narrow screen", async ({ admin: page, server }) => {
  sandboxIs(server, true);
  const work = await brought(page, server, { db: { command: "npx", args: ["-y", `db-server-${"x".repeat(150)}`, "--read-only"], env: { REGION: "${REGION:-eu}" } } });
  await work.open();
  await page.getByRole("button", { name: "Trust this workspace" }).click();
  await page.setViewportSize({ width: 320, height: 700 });
  await row(page, "db").getByRole("button", { name: "Add db" }).click();
  await expect(dialog(page, "Add db").getByLabel("REGION")).toHaveValue("eu");
  const wide = await page.evaluate("[...document.querySelectorAll('dialog, .screen-body, html')].filter((each) => each.scrollWidth > each.clientWidth).map((each) => each.className || each.tagName)");
  expect(wide).toEqual([]);
});
