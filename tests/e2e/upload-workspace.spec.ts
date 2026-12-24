import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { tar } from "../fixtures/archives.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

/** Says of the command sandbox what the test needs, whatever this computer has. Without it there is no git of the server's own either. */
const says = (server: TestServer, available: boolean) => {
  server.core.services.workspaceManager.ownGit = () => undefined;
  server.core.services.sandbox = () => (available ? { available } : { available, reason: "It is off in this test." }) as never;
};
async function add(page: Page, server: TestServer) {
  await page.goto(`http://localhost:${server.port}/#/workspaces`);
  await page.reload();
  await page.getByRole("button", { name: "Add a workspace" }).first().click();
  return page.getByRole("dialog", { name: "Add a workspace" });
}
const pressed = (name: string) => ({ name, exact: true, pressed: true });

test("where nothing can be cloned, the window begins with the upload, which works", async ({ admin: page, server }) => {
  says(server, false);
  const dialog = await add(page, server);
  await expect(dialog.getByRole("button", pressed("Upload"))).toBeVisible();
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/upload-workspace/${width}-${colorScheme}.png` });
  }
  const choosing = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose a .zip or .tar.gz file" }).click();
  const chooser = await choosing;
  const bad = { name: "bad.tar", mimeType: "application/x-tar", buffer: tar({ name: "../x", content: "x" }) };
  await chooser.setFiles(bad);
  await expect(page.getByText("This archive holds a file that would land outside the workspace (../x), so nothing was unpacked.")).toBeVisible();
  const again = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose a .zip or .tar.gz file" }).click();
  await (await again).setFiles({ name: "garden.tar.gz", mimeType: "application/gzip", buffer: gzipSync(tar({ name: "garden/a.txt", content: "tulip" }, { name: "garden/pipe", type: "6" })) });
  await expect(page.getByRole("heading", { name: "garden" })).toBeVisible();
  await expect(page.getByText("1 special file was left out.")).toBeVisible();
  await expect(page.getByText("a.txt")).toBeVisible();
  await page.screenshot({ path: "test-results/upload-workspace/made.png" });
});

test("a folder becomes a workspace without the sandbox", async ({ admin: page, server }) => {
  says(server, false);
  const folder = join(mkdtempSync(join(tmpdir(), "nh-yard-")), "yard");
  mkdirSync(join(folder, "beds"), { recursive: true });
  writeFileSync(join(folder, "beds/tulips.txt"), "red");
  const dialog = await add(page, server);
  const choosing = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose a folder" }).click();
  await (await choosing).setFiles(folder);
  await expect(page.getByRole("heading", { name: "yard" })).toBeVisible();
  await expect(page.getByText("beds")).toBeVisible();
});

test("where cloning works, the window begins with it", async ({ admin: page, server }) => {
  says(server, true);
  const dialog = await add(page, server);
  await expect(dialog.getByRole("button", pressed("Clone a repository"))).toBeVisible();
});
