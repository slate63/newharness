import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./helpers.ts";

test("trust is given to the texts that are shown, and asked for again when they are others", async ({ admin: page, server }) => {
  const { accounts, bus, spaces, workspaceManager: manager } = server.core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  const { id } = await manager.createScratch(space, "Garden");
  const write = (name: string, text: string) => writeFileSync(join(manager.folder(space, id), name), text);
  write("AGENTS.md", "Always say heron.\n@rules.md\n");
  write("rules.md", "Be brief.\n");
  write(".mcp.json", "{}");
  // Cloning needs the sandbox, which this computer may not have.
  const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", id) as { body: string };
  space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), kind: "clone", origin: "https://git.example/garden.git", trusted: false }), id);
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await page.reload();
  const question = page.getByRole("region", { name: "Do you trust what is in this workspace?" });
  const trust = question.getByRole("button", { name: "Trust this workspace" });
  const again = "The instructions for the assistant changed with this branch. Look at them before they are used.";
  await question.locator("summary", { hasText: "AGENTS.md" }).click();
  await expect(question.getByText("Always say heron.")).toBeVisible();
  await expect(question.locator("summary", { hasText: "rules.md" })).toBeVisible();
  await expect(question.getByRole("listitem")).toHaveText([".mcp.json"]);
  await expect(question).not.toContainText(again);

  // Somebody changes a file while the page is open: nothing is trusted, and the page shows how it is now.
  write("AGENTS.md", "Always say wren.\n");
  await trust.click();
  await expect(page.getByText("These files changed while you looked. Look again.")).toBeVisible();
  await expect(question.getByText("Always say wren.")).toBeVisible();
  expect(manager.trusted(space, id)).toBe(false);
  await trust.click();
  await expect(question).toHaveCount(0);

  // As after a switch to a branch with other instructions.
  write("AGENTS.md", `Always say magpie.\n${"Look at every file before you change it, and say what you changed. ".repeat(8)}\n`);
  expect(await manager.checkInstructions(space, id)).toBe(true);
  await expect(question).toContainText(again);
  // What changed is open at once.
  await expect(question.getByText("Always say magpie.")).toBeVisible();
  for (const [screen, address] of [["workspace", `workspaces/${id}`], ["agent", "agent"]] as const) {
    await page.goto(`http://localhost:${server.port}/#/${address}`);
    await expect(question).toContainText(again);
    await expect(question.getByText("Always say magpie.")).toBeVisible();
    for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 860 });
      await page.emulateMedia({ colorScheme });
      await question.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${screen} ${width}`).toBe(true);
      await page.screenshot({ path: `test-results/trust-${screen}-${width}-${colorScheme}.png` });
    }
  }
  await trust.click();
  await expect(question).toHaveCount(0);
  bus.toUser(space.id, { type: "workspaces.changed" });
  await expect(question).toHaveCount(0);
});
