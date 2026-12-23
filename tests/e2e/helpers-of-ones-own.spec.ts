import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { helpersOf } from "../../packages/core/src/helpers/own.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const spaceOf = ({ core: { services } }: TestServer) => services.spaces.get(services.accounts.users()[0]?.id as string);
const open = async (page: Page, server: TestServer): Promise<void> => {
  await page.goto(`http://localhost:${server.port}/#/settings/helpers`);
  await expect(page.getByRole("heading", { level: 1, name: "Helpers", exact: true })).toBeVisible();
};
const dialog = (page: Page) => page.getByRole("dialog");
const row = (page: Page, group: string, name: string) => page.getByRole("region", { name: group, exact: true }).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
const edit = async (page: Page, name: string, group = "Yours"): Promise<void> => {
  await row(page, group, name).getByRole("button", { name: `More for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(dialog(page).getByRole("heading", { name: `Edit ${name}` })).toBeVisible();
};
/** A workspace the person trusts, with one helper in it. */
async function workspaceWith(server: TestServer, name: string, text: string) {
  const { workspaceManager: manager } = server.core.services;
  const space = spaceOf(server);
  const { id } = await manager.createScratch(space, "Garden");
  const folder = join(manager.folder(space, id), ".agents", "agents");
  mkdirSync(folder, { recursive: true });
  const write = (content: string): void => writeFileSync(join(folder, `${name}.md`), content);
  write(text);
  return { id, write };
}
const file = (name: string, more = "", body = "Read the docs.") => `---\nname: ${name}\ndescription: Checks ${name}\n${more}---\n\n${body}\n`;

test("a helper is written in the form, opened as text and changed there, and the form shows it", async ({ admin: page, server }) => {
  await open(page, server);
  await expect(page.getByRole("region", { name: "Included with NewHarness" }).getByRole("listitem")).toHaveCount(5);
  await page.getByRole("button", { name: "New helper" }).click();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toBeFocused();
  await dialog(page).getByLabel("Name", { exact: true }).fill("Release Notes");
  await dialog(page).getByLabel("When should it be used?").fill('To write "release notes": from commits');
  await dialog(page).getByLabel("Instructions", { exact: true }).fill("Read the commits.\nBe brief.");
  await expect(dialog(page).getByRole("radio", { name: /^Look only/ })).toBeChecked();
  await dialog(page).getByLabel("Most steps").fill("201");
  await expect(dialog(page).getByText("Enter a number from 1 to 200.")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Save", exact: true })).toHaveAttribute("aria-disabled", "true");
  await dialog(page).getByLabel("Most steps").fill("25");
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  const mine = row(page, "Yours", "release-notes");
  await expect(mine).toContainText('To write "release notes": from commits');
  await expect(mine).toContainText("Looks only");
  await expect(mine.getByRole("switch", { name: "Use release-notes" })).toBeChecked();

  await edit(page, "release-notes");
  await dialog(page).getByRole("button", { name: "Edit as text" }).click();
  const text = dialog(page).getByLabel("The file of this helper");
  await expect(text).toHaveValue(/name: "Release Notes"[\s\S]*tools: \[read, search, find\]\nmaxTurns: 25\n---\n\nRead the commits\.\nBe brief\.\n$/);
  // Nothing was changed, so the way back needs no saving.
  await dialog(page).getByRole("button", { name: "Edit in the form" }).click();
  await dialog(page).getByRole("button", { name: "Edit as text" }).click();

  // What the server refuses is said here, and the text stays.
  const before = await text.inputValue();
  await text.fill(before.replace('"Release Notes"', "scout"));
  await dialog(page).getByRole("button", { name: "Save and show the form" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("scout is one of the app's own helpers. Choose another name.");
  await text.fill(before.replace("[read, search, find]", "[read, edit, write, run] # kept").replace("Be brief.", "Be long.").replace("maxTurns: 25", "maxTurns: 30\neffort: high\nskills: [tea]"));
  await dialog(page).getByRole("button", { name: "Save and show the form" }).click();
  await expect(dialog(page).getByLabel("Instructions", { exact: true })).toHaveValue("Read the commits.\nBe long.");
  await expect(dialog(page).getByLabel("Most steps")).toHaveValue("30");
  await expect(dialog(page).getByLabel("Effort")).toHaveValue("high");
  await expect(dialog(page).getByRole("radio", { name: /^Choose tools/ })).toBeChecked();
  await expect(dialog(page).getByRole("checkbox", { name: "Run command" })).toBeChecked();
  await expect(dialog(page).getByRole("checkbox", { name: "Search files" })).not.toBeChecked();
  await expect(dialog(page).getByRole("term").filter({ hasText: "Skills it loads" })).toBeVisible();

  // The form changes only what was changed in it.
  await dialog(page).getByLabel("Model", { exact: true }).selectOption({ label: "Utility model" });
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(mine).toContainText("Changes files and runs commands");
  await expect(mine).toContainText("Utility model");
  const kept = helpersOf(server.core.services).list(spaceOf(server), {})[0];
  expect(helpersOf(server.core.services).read(spaceOf(server), kept?.id as string).text).toContain("tools: [read, edit, write, run] # kept\nmaxTurns: 30\neffort: high\nskills: [tea]\nmodel: \"utility\"\n---");
});

test("a file with an unknown key is added, and the line Not used here names it", async ({ admin: page, server }) => {
  await open(page, server);
  const add = async (name: string, content: string | Buffer): Promise<void> => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Add a file" }).click();
    await (await chooser).setFiles({ name, mimeType: "text/markdown", buffer: Buffer.from(content) });
  };
  await add("large.md", "x".repeat(32 * 1024 + 1));
  await expect(page.getByText("This file is too large for a helper: at most 32 KB.")).toBeVisible();
  await add("binary.md", Buffer.from([0xff, 0xfe, 0x00]));
  await expect(page.getByText("This file is not plain text.")).toBeVisible();
  await add("nothing.md", "---\nname: tea\n---\nMake tea.");
  await expect(page.getByText("Say when it should be used. The assistant chooses by that.")).toBeVisible();
  await add("tea.md", file("tea", "color: green\ntools: Read, Bash\n"));
  await expect(row(page, "Yours", "tea")).toContainText("Not used here: color");
  await edit(page, "tea");
  await expect(dialog(page).getByText("Not used here: color")).toBeVisible();
  await dialog(page).getByLabel("When should it be used?").fill("To make tea");
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(page, "Yours", "tea")).toContainText("To make tea");
  await expect(row(page, "Yours", "tea")).toContainText("Not used here: color");
  await row(page, "Yours", "tea").getByRole("button", { name: "More for tea" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("You have not described any helpers yet.")).toBeVisible();
});

test("a workspace's helper is switched on only with the text that was shown", async ({ admin: page, server }) => {
  const { id, write } = await workspaceWith(server, "docs", file("docs", "model: Office/large\n", "Say heron."));
  await open(page, server);
  const docs = row(page, "From workspaces", "docs");
  const use = docs.getByRole("switch", { name: "Use docs" });
  await expect(docs).toContainText("Workspace Garden");
  await expect(use).not.toBeChecked();
  await use.click();
  await expect(dialog(page)).toContainText("Workspace Garden: you did not write this helper.");
  await expect(dialog(page)).toContainText("This helper cannot choose a connection, because it did not come from you.");
  await expect(dialog(page).getByText("Say heron.")).toBeVisible();
  await expect(use).not.toBeChecked();

  // Somebody changes the file while it is read: nothing is agreed to, and the page shows how it is now.
  write(file("docs", "tools: [Read, Bash]\n", "Say wren."));
  await dialog(page).getByRole("button", { name: "Switch it on" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("This helper changed. Look at it again.");
  await expect(dialog(page).getByText("Say wren.")).toBeVisible();
  await expect(dialog(page).getByText("run", { exact: true })).toBeVisible();
  const enabled = () => helpersOf(server.core.services).list(spaceOf(server), { workspaceId: id }).map((each) => each.enabled);
  expect(enabled()).toEqual([false]);
  await dialog(page).getByRole("button", { name: "Switch it on" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(use).toBeChecked();
  expect(enabled()).toEqual([true]);

  write(file("docs", "", "Say magpie."));
  await page.reload();
  await expect(docs).toContainText("Changed: look again");
  await expect(use).not.toBeChecked();
  await docs.getByRole("button", { name: "Look at docs" }).click();
  await expect(dialog(page).getByText("Say magpie.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Switch it on" }).click();
  await expect(use).toBeChecked();
  await use.click();
  await expect(use).not.toBeChecked();
  expect(enabled()).toEqual([false]);
});

test("a helper is given to a project, says who hides whom, and from nine on there is a word of caution", async ({ admin: page, server }) => {
  const { services } = server.core;
  const own = helpersOf(services);
  const space = spaceOf(server);
  await workspaceWith(server, "docs", file("docs"));
  own.save(space, { text: file("docs") });
  for (let n = 1; n <= 7; n++) own.save(space, { text: file(`number-${n}`) });
  await open(page, server);
  await expect(row(page, "From workspaces", "docs")).toContainText("Hidden by the one with the same name from: Yours");
  await expect(row(page, "Yours", "number-7")).toBeVisible();
  const caution = page.getByText("A small model chooses worse among more than 8 helpers.");
  await expect(caution).toHaveCount(0);
  await expect(page.getByLabel("Where it belongs")).toHaveCount(0);

  const project = services.projects.create(space, "Shed", "");
  services.bus.toUser(space.id, { type: "projects.changed" });
  own.save(space, { projectId: project.id, text: file("paint") });
  services.bus.toUser(space.id, { type: "helpers.changed" });
  await expect(row(page, "From projects", "paint")).toContainText("Project Shed");
  // Eight of the person's own and one of the project are at work together there.
  await expect(caution).toBeVisible();

  await edit(page, "number-1");
  await dialog(page).getByLabel("Where it belongs").selectOption({ label: "Only the project Shed" });
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(page, "From projects", "number-1")).toBeVisible();
  await expect(row(page, "Yours", "number-1")).toHaveCount(0);
  await row(page, "From projects", "paint").getByRole("switch").click();
  await expect(caution).toHaveCount(0);
});

test("notes that a helper has can be changed beside its form", async ({ admin: page, server }) => {
  const own = helpersOf(server.core.services);
  const { id } = own.save(spaceOf(server), { text: file("tea", "memory: true\n") });
  await open(page, server);
  await edit(page, "tea");
  await expect(dialog(page).getByRole("checkbox", { name: "Let it keep notes" })).toBeChecked();
  await expect(dialog(page).getByLabel("Its notes")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  own.update(spaceOf(server), { id, notes: "Green tea." });
  await page.reload();
  await edit(page, "tea");
  await dialog(page).getByLabel("Its notes").fill("Black tea.");
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(own.list(spaceOf(server), {})[0]).toMatchObject({ notes: "Black tea.", version: 3 });
});

test("at 390 pixels every button can be reached, and the pictures are taken", async ({ admin: page, server }) => {
  const own = helpersOf(server.core.services);
  await workspaceWith(server, "docs-check", file("docs-check", "color: blue\nmodel: Office/large\nskills: [house-style]\n", "Look at every page of the docs, and say which ones are older than the code.\n".repeat(6)));
  const first = own.save(spaceOf(server), { text: file("release-notes", "color: green\nmaxTurns: 900\n") });
  own.update(spaceOf(server), { id: first.id, pinned: true });
  own.save(spaceOf(server), { text: file("a-name-that-is-as-long-as-a-name-can-be1", "tools: [Read, Edit, Bash]\nmodel: main\n") });
  await open(page, server);
  /** Every control lies inside the window once it is scrolled to, and nothing lies on top of it. */
  const reachable = async (scope: string, what: string): Promise<void> => {
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), what).toBe(true);
    for (const control of await page.locator(scope).locator("button:visible, input:visible, select:visible, textarea:visible").all()) {
      await control.click({ trial: true });
      const place = await control.boundingBox();
      expect((place?.x ?? -1) >= 0 && (place?.x ?? 0) + (place?.width ?? 0) <= (page.viewportSize()?.width ?? 0), `${what}: ${await control.evaluate((element) => element.outerHTML.slice(0, 120))}`).toBe(true);
    }
  };
  const views: [string, () => Promise<void>][] = [
    ["list", async () => {}],
    ["look", async () => { await page.getByRole("button", { name: "Look at docs-check" }).click(); }],
    ["form", async () => { await edit(page, "release-notes"); await dialog(page).getByRole("radio", { name: /^Choose tools/ }).check(); }],
    ["text", async () => { await edit(page, "release-notes"); await dialog(page).getByRole("button", { name: "Edit as text" }).click(); }],
  ];
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    for (const [name, show] of views) {
      await show();
      if (name !== "list") await expect(dialog(page)).toBeVisible();
      await reachable(name === "list" ? ".settings-body" : "dialog[open]", `${name} ${width}`);
      await page.locator(name === "list" ? ".settings-body" : "dialog[open]").evaluate((element) => element.scrollTo(0, 0));
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: `test-results/helper-pictures/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
      }
      if (name === "form") {
        await page.locator("dialog[open]").evaluate((element) => element.scrollTo(0, element.scrollHeight));
        await page.screenshot({ path: `test-results/helper-pictures/form-end-${width}.png`, animations: "disabled" });
      }
      if (name !== "list") await dialog(page).getByRole("button", { name: "Close" }).first().click();
      await expect(dialog(page)).toHaveCount(0);
    }
  }
});
