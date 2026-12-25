import { zip } from "../fixtures/archives.ts";
import { TestClient } from "../fixtures/client.ts";
import { confirmPassword, expect, password, test } from "./helpers.ts";

const files = (version: string, over: Record<string, string> = {}) => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name: "review-kit", version, description: "Reviews what changed, with a helper and two checks.", author: { name: "Acme" }, license: "MIT" }),
  "skills/review/SKILL.md": "---\nname: review\ndescription: Reviews the work before it is handed over.\n---\nLook at it closely.\n", "commands/ship.md": "Ship it now.",
  "agents/security.md": "---\nname: security\ndescription: Looks for holes.\ntools: Read\n---\nLook for holes.",
  "hooks/hooks.json": JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "npm test" }] }] } }),
  ".mcp.json": JSON.stringify({ mcpServers: { issues: { type: "http", url: "https://issues.example/mcp", headers: { Authorization: "Bearer ${ISSUES_KEY}" } }, local: { command: "node", args: ["./server.js"] } } }), "server.js": "// a program", "themes/dark.json": "{}", ...over,
});
const archive = (version: string, over = {}) => zip(...Object.entries(files(version, over)).map(([name, content]) => ({ name: `review-kit/${name}`, content })));

for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) test(`plugins ${width} ${colorScheme}`, async ({ admin: page, server }) => {
  test.setTimeout(150_000);
  const shot = async (name: string) => { await page.waitForTimeout(400); await page.screenshot({ path: `test-results/pictures/plugins-${name}-${width}-${colorScheme}.png` }); };
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme });
  const home = `http://localhost:${server.port}/`, dialog = page.getByRole("dialog");
  await page.goto(`${home}#/settings/plugins`);
  await expect(page.getByText("You have no plugins yet.")).toBeVisible();
  await shot("none");
  const add = async (version: string, over = {}) => {
    const picking = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add a file" }).click();
    await (await picking).setFiles({ name: "review-kit.zip", mimeType: "application/zip", buffer: archive(version, over) });
  };
  await add("2.1.0");
  await expect(dialog.getByRole("heading", { name: "Add “review-kit” 2.1.0?" })).toBeVisible();
  await shot("scan");
  for (const button of await dialog.getByRole("button", { name: /^Show / }).all()) await button.click();
  await expect(dialog.getByText("Look at it closely.")).toBeVisible();
  await dialog.getByText("Then what the model reads").scrollIntoViewIfNeeded();
  await shot("scan-open");
  await dialog.getByText("For everyone on this server").scrollIntoViewIfNeeded();
  await shot("scan-end");
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await confirmPassword(page);
  await expect(page.getByRole("heading", { name: "review-kit" })).toBeVisible();
  await shot("installed");
  await page.getByText("What it brings").click();
  await page.getByText("What it brings").scrollIntoViewIfNeeded();
  await expect(page.getByRole("link", { name: /^Look and agree: after-tool 1/ })).toBeVisible();
  await shot("parts");
  await page.getByRole("link", { name: /^Look and agree: after-tool 1/ }).click();
  await expect(page.getByRole("heading", { name: "From plugins" })).toBeVisible();
  await page.getByRole("button", { name: "Look and agree" }).first().click();
  await shot("hook");
  await page.goto(`${home}#/mcp`);
  await expect(page.getByRole("link", { name: "Plugin review-kit" }).first()).toBeVisible();
  await shot("servers");
  await page.goto(`${home}#/skills`);
  await expect(page.getByRole("heading", { name: "From plugins" })).toBeVisible();
  await page.getByRole("link", { name: "review-kit:review" }).click();
  await expect(page.getByText("It came with a plugin and goes with it.")).toBeVisible();
  await page.goto(`${home}#/settings/plugins`);
  await add("2.2.0", { "skills/review/SKILL.md": "---\nname: review\ndescription: Reviews the work in two rounds.\n---\nLook at it closely, twice.\n", "agents/security.md": "", "agents/style.md": "---\nname: style\ndescription: Looks at the style.\n---\nLook at the style." });
  await expect(dialog.getByRole("heading", { name: "Update “review-kit” to 2.2.0?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Show review-kit:review" }).click();
  await dialog.getByText("Installed now").scrollIntoViewIfNeeded();
  await shot("update");
  await dialog.getByRole("button", { name: "Update", exact: true }).click();
  await confirmPassword(page);
  await page.getByRole("button", { name: "More for review-kit" }).click();
  await expect(page.getByRole("menuitem", { name: "Go back to 2.1.0" })).toBeVisible();
  await shot("menu");
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await expect(dialog.getByText(/^Removes 2 skills, .*hook and the MCP servers issues and local with their saved keys\.$/)).toBeVisible();
  await shot("remove");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add by address" }).click();
  await shot("address");
  await dialog.getByLabel("Address", { exact: true }).fill("https://files.example/page");
  await dialog.getByRole("button", { name: "Look at it" }).click();
  await expect(dialog.getByText("Download the file and add it.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core, space = services.spaces.get((await ada.call("server.info", {})).user.id);
  space.db.run("INSERT INTO catalogues (id, version, hash, updated_at, url, body) VALUES ('list', 1, '', ?, 'https://github.com/acme/plugins', ?)", new Date().toISOString(), JSON.stringify({ title: "acme-tools", readAt: new Date().toISOString(), problem: "", entries: [{ name: "review-kit", about: "Reviews what changed.", url: "https://github.com/acme/plugins/tree/HEAD/review-kit", why: "" }, { name: "linter", about: "Lints.", url: null, why: "This plugin is installed by running a program, which this app does not do." }] }));
  await page.reload();
  await page.getByRole("button", { name: "Open acme-tools" }).click();
  await expect(page.getByRole("button", { name: "Add review-kit" })).toBeVisible();
  await page.getByRole("heading", { name: "Lists of plugins" }).scrollIntoViewIfNeeded();
  await shot("list");
});
