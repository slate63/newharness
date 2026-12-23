import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import type { TestServer } from "../fixtures/server.ts";
import { archivesOf } from "../../packages/core/src/archive/places.ts";
import { TestClient } from "../fixtures/client.ts";
import { expect, password, test } from "./helpers.ts";

/** A workspace with files, on a server that cannot run commands. */
async function website(page: Page, server: TestServer) {
  const { services } = server.core;
  services.sandbox = () => ({ available: false, reason: "This computer cannot confine programs." });
  const { accounts, spaces, workspaceManager: manager } = services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const { id } = await manager.createScratch(space, "website");
  const files = { "src/x.ts": 50, "src/deep/y.ts": 2_000, "node_modules/a/b.js": 800_000, ".git/config": 120_000, "note.txt": 10 };
  for (const [path, bytes] of Object.entries(files)) { const file = join(manager.folder(space, id), path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.alloc(bytes, "x")); }
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await page.reload();
  return { id, space, services };
}
const dialog = (page: Page) => page.getByRole("dialog");
async function saved(page: Page): Promise<{ name: string; files: string[] }> {
  const waiting = page.waitForEvent("download");
  await dialog(page).getByRole("button", { name: "Download", exact: true }).click();
  const download = await waiting;
  await expect(dialog(page)).toHaveCount(0);
  return { name: download.suggestedFilename(), files: execFileSync("unzip", ["-Z1", await download.path()], { encoding: "utf8" }).split("\n").filter((name) => name && !name.endsWith("/")).toSorted() };
}

test("a workspace can be downloaded where commands cannot run, and without what can be made again", async ({ admin: page, server }) => {
  await website(page, server);
  await page.getByRole("button", { name: "Download everything" }).click();
  await expect(dialog(page)).toContainText("About 922.1 KB in 5 files, before packing.");
  await expect(dialog(page)).toContainText("If a download breaks off, start it again. It cannot be continued.");
  await expect(dialog(page)).not.toContainText("An agent is working");
  await expect(dialog(page).getByRole("checkbox", { name: "Git history (120 KB)" })).toBeChecked();
  const packages = dialog(page).getByRole("checkbox", { name: "Installed packages (800 KB)" });
  await expect(packages).toBeChecked();
  for (const [width, colorScheme] of [[390, "light"], [390, "dark"], [1280, "light"], [1280, "dark"]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    expect(await dialog(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/pictures/workspace-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await packages.uncheck();
  await expect(dialog(page)).toContainText("About 122.1 KB, before packing.");
  expect(await saved(page)).toEqual({ name: "website.zip", files: [".git/config", "note.txt", "src/deep/y.ts", "src/x.ts"] });
});

test("one folder can be downloaded, and one file", async ({ admin: page, server }) => {
  await website(page, server);
  await page.getByRole("button", { name: /^src/ }).click();
  if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: "test-results/pictures/folder.png" });
  await page.getByRole("button", { name: "Download this folder" }).click();
  await expect(dialog(page).getByRole("heading")).toHaveText("Download the folder src");
  await expect(dialog(page)).toContainText("About 2.1 KB in 2 files, before packing.");
  await expect(dialog(page).getByRole("checkbox")).toHaveCount(0);
  expect(await saved(page)).toEqual({ name: "src.zip", files: ["deep/y.ts", "x.ts"] });
  // Deeper, and back by the path above the list.
  await page.getByRole("button", { name: /^deep/ }).click();
  await expect(page.getByRole("button", { name: /^y\.ts/ })).toBeVisible();
  await page.getByRole("navigation", { name: "Files" }).getByRole("button", { name: "src" }).click();
  await page.getByRole("button", { name: /^x\.ts/ }).click();
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  expect((await waiting).suggestedFilename()).toBe("x.ts");
});

test("the dialog says when an agent works there, and why a download is refused", async ({ admin: page, server, script }) => {
  const { id, space, services } = await website(page, server);
  script(() => ({ text: "Done.", delayMs: 60_000 }));
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { id: conversation } = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
  await ada.call("conversations.send", { id: conversation, text: "Work." });
  const { free } = archivesOf(services).places.take(space.id);
  await page.getByRole("button", { name: "Download everything" }).click();
  await expect(dialog(page)).toContainText("An agent is working here, so files may be caught half changed.");
  await dialog(page).getByRole("button", { name: "Download", exact: true }).click();
  await expect(dialog(page)).toContainText("Another download is being packed for you. Wait until it is done, or cancel it in your browser.");
  await page.setViewportSize({ width: 390, height: 800 });
  if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: "test-results/pictures/workspace-busy-390.png", animations: "disabled" });
  free();
  expect((await saved(page)).files).toHaveLength(5);
  ada.close();
});
