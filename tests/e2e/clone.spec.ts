import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { hosting, runHere } from "../fixtures/built-in-git.ts";
import { Repository } from "../fixtures/git-cases.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { expect, test } from "./helpers.ts";

test("a server without the sandbox clones the newest commits, and fetches the rest when asked", async ({ admin: page, server }) => {
  const host = new GitHttp();
  const bare = host.repository("shop.git");
  const theirs = new Repository(mkdtempSync(join(tmpdir(), "nh-theirs-")));
  for (let at = 0; at < 55; at++) theirs.git("commit", "-q", "--allow-empty", "-m", String(at));
  theirs.put("README.md", "# Shop\n").put(".gitattributes", "*.bin filter=lfs\n").commit();
  theirs.git("push", "-q", bare, "main");
  await host.listen();
  try {
    writeServerSettings(server.core.services.db, { allowedPrivate: [...server.core.services.settings().allowedPrivate, "127.0.0.1"] });
    // Whatever this computer has.
    server.core.services.sandbox = () => ({ available: false, reason: "It is off in this test." });
    // The process that does it needs Linux. Here it is done in the test, and the way over the network is tested elsewhere.
    server.core.services.workspaceManager.ownGit = () => runHere(hosting(bare));
    await page.reload();
    await page.goto(`http://localhost:${server.port}/#/workspaces`);
    await page.getByRole("button", { name: "Add a workspace" }).click();
    await page.getByLabel("Address of the repository").fill(host.address("shop.git"));
    await page.locator("dialog[open]").getByRole("button", { name: "Clone", exact: true }).click();
    const all = page.getByRole("button", { name: "Fetch all history" });
    await expect(all).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Only the newest 50 commits were fetched.")).toBeVisible();
    await expect(page.getByText("This repository keeps large files elsewhere (Git LFS). They were not fetched.")).toBeVisible();
    await expect(page.getByText("main, nothing uncommitted")).toBeVisible();
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await all.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `test-results/clone/${width}-${colorScheme}.png`, animations: "disabled" });
      }
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
    }
    await all.click();
    await expect(all).toHaveCount(0);
    await expect(page.getByText("Only the newest 50 commits were fetched.")).toHaveCount(0);
  } finally { host.close(); }
});
