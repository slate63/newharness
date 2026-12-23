import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { confirmPassword, expect, test } from "./helpers.ts";

test("an export says how much it is, takes the chosen workspaces along, and asks for the password", async ({ admin: page, server }) => {
  const { accounts, spaces, workspaceManager: manager } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const long = `a-long-name-without-a-break-${"x".repeat(50)}`;
  const ids: Record<string, string> = {};
  for (const [name, files] of Object.entries({ website: { ".env": 50, ".git/config": 120_000, "node_modules/a/b.js": 800_000 }, [long]: { "big.bin": 3_000_000 } })) {
    ids[name] = (await manager.createScratch(space, name)).id;
    for (const [path, bytes] of Object.entries(files)) { const file = join(manager.folder(space, ids[name]), path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.alloc(bytes, "x")); }
  }
  await page.goto(`http://localhost:${server.port}/#/settings/storage`);
  await expect(page.getByRole("main")).toContainText("Everything the server stores for you, in one file. Passwords and private conversations are not in it.");
  await page.getByRole("button", { name: "Export everything" }).click();
  const dialog = page.getByRole("dialog", { name: "Export everything" });
  await expect(dialog.getByRole("status")).toHaveText(/^About 3\.9 MB in \d+ files, before packing\.$/);
  await expect(dialog.getByRole("checkbox", { name: "website (920.1 KB)" })).toBeChecked();
  for (const [width, colorScheme] of [[390, "light"], [390, "dark"], [1280, "light"], [1280, "dark"]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    expect(await dialog.evaluate((element) => [element, ...element.querySelectorAll("fieldset")].every((each) => each.scrollWidth <= each.clientWidth))).toBe(true);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/pictures/export-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  // Without the only workspace that has any, there is no history to choose.
  await dialog.getByRole("checkbox", { name: /^website/ }).uncheck();
  await expect(dialog.getByRole("checkbox", { name: /^Git history/ })).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: /^website/ }).check();
  await dialog.getByRole("checkbox", { name: /^a-long-name/ }).uncheck();
  await dialog.getByRole("checkbox", { name: "Installed packages (800 KB)" }).uncheck();
  await expect(dialog.getByRole("status")).toHaveText(/^About 1\d\d(\.\d)? KB, before packing\.$/);
  const waiting = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await confirmPassword(page);
  const download = await waiting;
  await expect(dialog).toHaveCount(0);
  expect(download.suggestedFilename()).toBe("newharness-ada.zip");
  const names = execFileSync("unzip", ["-Z1", await download.path()], { encoding: "utf8" }).split("\n").filter((name) => name && !name.endsWith("/"));
  const folder = `workspaces/website-${ids.website?.slice(0, 6)}`;
  expect(names.filter((name) => name.startsWith("workspaces/")).toSorted()).toEqual([`${folder}/.env`, `${folder}/.git/config`]);
  expect(names).toContain("about.txt");
});
