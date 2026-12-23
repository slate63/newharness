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
  const label = page.locator(".composer .picker-model");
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

test("a program that answers with another model is said once, and the reply names that model", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Hello from the model.", reasoning: "Hm." }));
  const { services } = server.core;
  const user = services.accounts.users()[0]?.id as string;
  const connectionId = services.connections.list(user)[0]?.id as string;
  services.connections.updateModel(user, { connectionId, model: "fake-model" }, { tools: true, reasoning: true });
  const replies = page.getByRole("article").getByText("Hello from the model.");
  const say = async (text: string, count: number) => { await send(page, text); await expect(replies).toHaveCount(count); };
  server.model.answersAs = "fake-model:latest";
  await say("one", 1);
  server.model.answersAs = "someone/meadow-7b.gguf";
  await say("two", 2);
  const line = page.getByText("The model program answered with meadow-7b instead of fake-model.");
  await expect(line).toHaveCount(1);
  await say("three", 3);
  await expect(line).toHaveCount(1);
  await expect(page.locator(".message-reply .message-head strong")).toHaveText(["fake-model", "meadow-7b", "meadow-7b"]);
  await expect(page.getByText("Prepared again for the model that now answers")).toHaveCount(1);
  server.model.answersAs = "fake-model";
  await say("four", 4);
  await expect(page.getByText("The model program answered with fake-model again.")).toHaveCount(1);
  await page.reload();
  await expect(line).toHaveCount(1);
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 1100 });
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await expect(line).toBeVisible();
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/other-model/line-${width}-${colorScheme}.png` });
  }
});
