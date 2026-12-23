import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { sha256 } from "../../packages/core/src/storage/ids.ts";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

/** Pictures in light and dark, wide and on a phone. */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      expect(await page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), `${name} at ${width} pixels`).toBe(true);
      await page.screenshot({ path: `test-results/undo-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
}
async function agent(page: Page, server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const workspace = await ada.call("workspaces.create", { kind: "scratch", name: "Papers" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits" });
  const { services } = server.core;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  ada.close();
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  return { services, workspaceId: workspace.id, folder: services.workspaceManager.folder(space, workspace.id), objects: join(space.folder, "snapshots/objects") };
}

test("a line says that the state of the files is being saved when that takes a while, and goes away", async ({ admin: page, server }) => {
  const { services, folder } = await agent(page, server);
  writeFileSync(join(folder, "a.txt"), "slow to save");
  const { disk } = services;
  const real = disk.ensureRoom;
  const gate = Promise.withResolvers<void>();
  // The thread that saves waits for its answer.
  disk.ensureRoom = async () => { await gate.promise; return () => {}; };
  const line = page.getByRole("status").filter({ hasText: "Saving the state of the files" });
  try {
    await box(page).fill("hello");
    await box(page).press("Enter");
    await expect(line).toBeVisible({ timeout: 10_000 });
    await look(page, "saving");
  } finally { gate.resolve(); disk.ensureRoom = real; }
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(line).toHaveCount(0);
});

test("files go back without the sandbox, and one that cannot is named", async ({ admin: page, server }) => {
  const { folder, objects } = await agent(page, server);
  const at = (name: string) => join(folder, name);
  for (const name of ["a.txt", "b.txt"]) writeFileSync(at(name), `old ${name}`);
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  for (const name of ["a.txt", "b.txt"]) writeFileSync(at(name), `new ${name}`);
  const lost = sha256("old b.txt");
  rmSync(join(objects, lost.slice(0, 2), lost.slice(2)));
  await page.getByRole("button", { name: "Go back to before this message" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("radio", { name: /^Files only/ }).check();
  await dialog.getByRole("button", { name: "Go back" }).click();
  await expect(dialog.getByRole("listitem").first()).toHaveText("1 file could not be put back: b.txt.");
  expect(["a.txt", "b.txt"].map((name) => readFileSync(at(name), "utf8"))).toEqual(["old a.txt", "new b.txt"]);
  await look(page, "named");
});

test("a workspace says how long earlier versions are kept", async ({ admin: page, server }) => {
  const { workspaceId } = await agent(page, server);
  await page.goto(`http://localhost:${server.port}/#/workspaces/${workspaceId}`);
  await expect(page.getByText("Earlier versions of files, also of deleted ones, are kept for 30 days so that you can go back.")).toBeVisible();
  await look(page, "kept");
});
