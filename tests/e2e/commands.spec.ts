import { onBuiltInShell, whyNot } from "../fixtures/built-in-shell.ts";
import { box, confirmPassword, expect, send, test } from "./helpers.ts";

test("commands in the built-in shell are named in the bar, on the card and at the step", async ({ admin: page, server, script }, info) => {
  const pictures = async (name: string, seen: () => Promise<void>) => {
    for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme });
      await seen();
      await page.screenshot({ animations: "disabled", path: info.outputPath(`${name}-${width}-${colorScheme}.png`) });
    }
  };
  const ran = onBuiltInShell(server.core, () => "3 table.csv");
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "The table has 3 rows." } : { calls: [{ name: "run", args: { command: "touch seen; wc -l table.csv", reason: "To count the rows" } }] }));
  await send(page, "How many rows?");
  const card = page.getByRole("region", { name: "Waiting for you" });
  await pictures("card", () => expect(card.getByText("Commands: built-in shell")).toBeVisible());
  const bar = page.locator(".place-note");
  await expect(bar).toHaveText("Commands: built-in shell");
  await page.setViewportSize({ width: 390, height: 900 });
  // A phone has no room for it in the bar, so it stands with the modes.
  await expect(bar).toBeHidden();
  await card.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("The table has 3 rows.")).toBeVisible();
  expect(ran).toEqual(["touch seen; wc -l table.csv"]);
  await page.getByRole("button", { name: /^Permissions: / }).click();
  await expect(page.getByText(/^Commands: built-in shell\. Text commands and Python work\./)).toBeVisible();
  await page.screenshot({ animations: "disabled", path: info.outputPath("modes-390.png") });
  await page.keyboard.press("Escape");
  await page.locator("details.tool summary").click();
  await pictures("step", () => expect(page.getByText("Ran in the built-in shell")).toBeVisible());
});

test("the built-in shell is switched off and on in the settings of the server", async ({ admin: page, server }, info) => {
  onBuiltInShell(server.core);
  await page.goto(`http://localhost:${server.port}/#/settings/server`);
  await page.reload();
  const shell = page.getByRole("switch", { name: "Built-in shell" });
  await expect(shell).toBeChecked();
  await expect(page.getByText(`Why there is no command sandbox: ${whyNot}`)).toBeVisible();
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    await shell.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: info.outputPath(`settings-${width}-${colorScheme}.png`) });
  }
  await shell.click();
  await confirmPassword(page);
  await expect(shell).not.toBeChecked();
  await page.goto(`http://localhost:${server.port}/#/skills`);
  await expect(page.getByText(/^Commands cannot run on this server.*switched off now/)).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/settings/server`);
  await shell.click();
  await confirmPassword(page);
  await expect(shell).toBeChecked();
});
