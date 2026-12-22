import { expect, send, test } from "./helpers.ts";

test("after an answer from another model, that model stands beside the message box", async ({ admin: page, server }) => {
  const { services } = server.core;
  const user = services.accounts.users()[0]?.id as string;
  // The same program under a second name, as when a person adds a model by hand.
  const garden = services.connections.save(user, "shared", { name: "Garden", kind: "openai", address: `http://127.0.0.1:${server.modelPort}`, enabled: true, custom: { apiPath: "", modelNames: ["meadow"], contextSize: 32_768, extraBody: {} } });
  await services.network.apply();
  await services.connections.refresh(user, garden.id);
  await page.reload();
  await send(page, "hello there");
  const answers = page.getByRole("article").getByText("Hello from the model.");
  await expect(answers).toBeVisible();
  const label = page.locator(".picker-fixed");
  await expect(label).toHaveText("fake-model");
  await page.getByRole("button", { name: "Answer again with another model" }).click();
  await page.getByRole("menuitemradio", { name: /meadow/ }).click();
  await expect(page.getByText("Answered by meadow from here on")).toBeVisible();
  await expect(label).toHaveText("meadow");
  await expect(answers).toBeVisible();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    // The side bar slides away on a narrow screen.
    await page.waitForTimeout(400);
    await expect(label).toHaveText("meadow");
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/other-model/label-${width}-${colorScheme}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(label).toHaveText("meadow");
  // A conversation from an earlier version still names the model it began with.
  const space = services.spaces.get(user);
  const id = space.conversations.list()[0]?.id as string;
  space.conversations.update(id, { model: { ...space.conversation(id).model, model: "fake-model" } });
  await page.reload();
  await expect(label).toHaveText("meadow");
  await page.getByRole("button", { name: "Previous version" }).click();
  await expect(label).toHaveText("fake-model");
});
