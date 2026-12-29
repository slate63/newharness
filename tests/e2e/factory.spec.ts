import type { Brief, LineSettings } from "../../packages/protocol/src/index.ts";
import { hashBrief } from "../../packages/core/src/factory/brief.ts";
import { factoryStore } from "../../packages/core/src/factory/store.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const attack = '<img src=x onerror="window.pwned=1">';
const settings: LineSettings = {
  checks: [], tests: { all: "npm test -- {report}", one: "npm test -- {report} {file}", minutes: 10 }, testFiles: ["**/*.test.ts"], locked: [],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};
const brief: Brief = { happens: "Rain comes in.", should: "It stays dry.", show: "Let it rain.", files: ["src/roof.ts"], statements: ["Rain stays outside.", "The door still opens."], outOfScope: "The colour." };
const answer = "## What happens\nThe window leaks.\n## What should happen\nIt holds.\n## How to show it\nLet it rain.\n## Files\n- src/window.ts\n## Must hold afterwards\n- Rain stays outside.\n- The window still opens.\n## Out of scope\nThe colour.";

/** A line that is switched on, as if its checks had passed. The test server has no sandbox to try them in. */
async function lineIn({ core: { services } }: TestServer) {
  const space = services.spaces.get(services.accounts.users()[0]?.id ?? ""), kept = factoryStore(services);
  const { id: workspaceId } = await services.workspaceManager.createScratch(space, "Garden");
  const { id: lineId } = kept.saveLine(space, { workspaceId, name: "Garden", base: "main", settings, on: true, problem: "", tried: null, packages: null });
  return { space, kept, add: (title: string, report = "It is wrong.") => kept.create(space, { lineId, title, report }).id };
}

test("a report becomes a brief that the person changes and approves, and the board says what it waits for", async ({ admin: page, server, script }) => {
  script(() => ({ text: answer }));
  const { space, kept, add } = await lineIn(server);
  kept.change(space, add("The roof leaks"), { state: "approve", brief, briefHash: hashBrief(brief) });
  kept.change(space, add("The fence hums"), { state: "stopped", reason: "The bug could not be shown with a test." });
  kept.change(space, add("The gate is green"), { state: "turned-down", reason: "It should be." });
  const inWork = add("The bell is late");

  await page.goto(`http://localhost:${server.port}/#/factory`);
  const group = (name: string) => page.getByRole("region", { name });
  await expect(page.getByText("Experimental", { exact: true })).toBeVisible();
  await expect(group("Needs you").getByRole("link")).toHaveText(["#1 The roof leaks", "#2 The fence hums"]);
  await expect(group("Working").getByRole("link")).toHaveText(["#4 The bell is late"]);
  await expect(group("Done this week").getByRole("link")).toHaveText(["#3 The gate is green"]);
  // The next one would wait for its brief.
  kept.deleteOrder(space, inWork);
  await expect(group("Working")).toHaveCount(0);

  await page.getByRole("button", { name: "New work order" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("The window leaks");
  await page.getByRole("textbox", { name: "Report" }).fill(`It drips. ${attack}`);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Read the brief and decide" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(`It drips. ${attack}`)).toBeVisible();
  await expect(page.locator("main img")).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as { pwned?: number }).pwned)).toBeUndefined();

  await page.getByRole("button", { name: "Edit the brief" }).click();
  await page.getByRole("textbox", { name: "Statement 2" }).fill("The window opens and shuts.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "The window opens and shuts." })).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("heading", { name: "It cannot begin now" })).toBeVisible();

  const [order] = kept.inState(space, "waiting"), why = order?.asks?.text ?? "";
  expect(order).toMatchObject({ title: "The window leaks", brief: { statements: ["Rain stays outside.", "The window opens and shuts."] }, asks: { kind: "cannot-now" } });
  expect(why).not.toBe("");
  await page.getByRole("link", { name: "Back to the factory" }).click();
  await expect(group("Waiting").getByRole("link")).toHaveText([/The window leaks/]);
  await expect(group("Waiting").getByText(why)).toBeVisible();
});

test("a stopped work order says why and can be turned down", async ({ admin: page, server }) => {
  const { space, kept, add } = await lineIn(server), id = add(`The fence hums ${attack}`, attack);
  kept.change(space, id, { state: "stopped", reason: "The bug could not be shown with a test." });
  await page.goto(`http://localhost:${server.port}/#/factory/${id}`);
  const next = page.getByRole("region", { name: "What comes next" });
  await expect(next.getByText("The bug could not be shown with a test.")).toBeVisible();
  await expect(next.getByRole("button")).toHaveText(["Turn down"]);
  await next.getByRole("button", { name: "Turn down" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Why" }).fill("It hums on purpose.");
  await dialog.getByRole("button", { name: "Turn down" }).click();
  await expect(next.getByRole("heading", { name: "Turned down" })).toBeVisible();
  await expect(next.getByText("It hums on purpose.")).toBeVisible();
  expect(kept.order(space, id).state).toBe("turned-down");
  await expect(page.locator("main img")).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as { pwned?: number }).pwned)).toBeUndefined();
  // Deleted somewhere else: nothing of it stays.
  kept.deleteOrder(space, id);
  await expect(page.getByText("That work order no longer exists.")).toBeVisible();
  await expect(next).toHaveCount(0);
});
