import { isHelper } from "../fixtures/leaving.ts";
import { box, expect, test } from "./helpers.ts";

test("a helper of one's own is in the list after a slash, and starts at once with what is written after its name", async ({ admin: page, server, script }) => {
  const { services } = server.core;
  const { helpersOf } = await import("../../packages/core/src/helpers/own.ts");
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const save = (name: string, description: string) => helpersOf(services).save(space, { text: `---\nname: ${name}\ndescription: ${description}\ntools: read\n---\nWrite the notes.` });
  save("release-notes", "Writes release notes from the commits since a tag");
  helpersOf(services).update(space, { id: save("switched-off", "Does nothing").id, enabled: false });
  script((request) => ({ text: isHelper(request) ? "Version 2 opens faster." : "The notes are ready." }));

  // A chat has no helpers.
  await box(page).fill("/helper");
  await expect(page.getByRole("option", { name: /helper:/ })).toHaveCount(0);

  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(page.getByRole("heading", { name: "New agent work" })).toBeVisible();
  await box(page).fill("/helper");
  const line = page.getByRole("option", { name: /helper:release-notes/ });
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(line).toBeVisible();
    expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/helper-command/menu-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await expect(page.getByRole("option", { name: /switched-off/ })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(box(page)).toHaveValue("/helper:release-notes ");
  await expect(page.getByText("what it should do")).toBeVisible();
  await box(page).pressSequentially("for version 2");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article").getByText("The notes are ready.")).toBeVisible();
  expect(server.model.requests).toHaveLength(2);
});
