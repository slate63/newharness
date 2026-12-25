// TEMPORARY: the real page of the real server, in the app.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { heldId } from "../../packages/core/src/folders/held.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { FakeHolder, folderOf } from "../fixtures/holder-temp.ts";
import { startTestServer } from "../fixtures/server.ts";
import { launch, mainPage, ownPage, press, seenBy, signUp } from "./launch.ts";

const pictures = join(import.meta.dirname, "../../test-results/pictures");
mkdirSync(pictures, { recursive: true });

for (const build of ["real", "filled"] as const) test(`the interface in the app: ${build}`, async () => {
  const server = await startTestServer({ model: new FakeModel(() => ({ text: "Hello from the model." })) });
  const address = `http://localhost:${server.port}`, workspace = heldId("device-of-ada", "folder-1");
  const running = await launch(address, { env: { NH_NOTICES: "yes", ...(build === "filled" && { NH_WORKSPACE: workspace }) }, ...(build === "filled" && { main: join(import.meta.dirname, "filled") }) });
  const page = await mainPage(running);
  await signUp(running, page, server.setupCode());
  const go = (to: string) => page.evaluate((hash) => { (globalThis as unknown as { location: { hash: string } }).location.hash = hash; }, to);

  await page.getByRole("button", { name: /Location/ }).click();
  await expect(page.getByRole("menuitemradio", { name: /This computer/ })).toContainText(build === "real" ? "This version of the app cannot link folders yet." : "Folders are for agent work.");
  await page.screenshot({ path: join(pictures, `location-chat-${build}-${process.platform}.png`) });
  await page.keyboard.press("Escape");

  await go("#/settings/general");
  const notifications = page.getByRole("switch", { name: "Notifications", exact: true });
  await notifications.click();
  await expect(notifications).toBeChecked();
  await page.screenshot({ path: join(pictures, `settings-${build}-${process.platform}.png`) });

  if (build === "filled") {
    const user = server.core.services.accounts.users()[0];
    const mac = new FakeHolder(server, user?.id ?? "", "device-of-ada");
    mac.files.set("/workspace/a.txt", "one\n");
    mac.folders = [folderOf("folder-1")];
    await mac.connect();
    await go("#/workspaces");
    await page.getByRole("button", { name: "Folders on this computer" }).click();
    await expect((await ownPage(running, "folders")).getByText("Papers")).toBeVisible();
    await page.screenshot({ path: join(pictures, `workspaces-${process.platform}.png`) });
    await page.getByRole("link", { name: /Papers/ }).first().click();
    await page.getByRole("button", { name: /a\.txt/ }).first().click();
    const reveal = page.getByRole("button", { name: process.platform === "darwin" ? "Show in Finder" : "Show in the file manager" });
    await reveal.click();
    await expect.poll(async () => (await seenBy(running)).shown.length).toBe(1);
    expect((await seenBy(running)).shown[0]).toMatch(/project-a[\\/]a\.txt$/);
    await page.screenshot({ path: join(pictures, `file-${process.platform}.png`) });

    await go("#/agent");
    for (const answer of ["#no", "#yes"]) {
      await page.getByRole("button", { name: /^Location/ }).click();
      await page.getByRole("menuitemradio", { name: /^This computer/ }).click();
      const asked = await ownPage(running, "folder");
      await press(asked, answer);
      // A folder is linked only by the yes.
      expect(await running.evaluate(() => (globalThis as unknown as { did: { linked: unknown[] } }).did.linked)).toEqual(answer === "#no" ? [] : [{ name: "project-a", mode: "ask" }]);
      await page.waitForTimeout(500);
      await expect(page.getByRole("button", { name: /^Location/ })).toContainText(answer === "#no" ? "Server" : "MacBook: Papers");
    }
    await page.screenshot({ path: join(pictures, `agent-${process.platform}.png`) });
    await mac.leave();
  } else {
    await go("#/workspaces");
    await expect(page.getByRole("button", { name: /Add/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Folders on this computer" })).toHaveCount(0);
  }
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await server.stop();
});

test("a click on a notification opens its conversation", async () => {
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  const server = await startTestServer({ model });
  const running = await launch(`http://localhost:${server.port}`, { env: { NH_NOTICES: "yes" } });
  const page = await mainPage(running);
  await signUp(running, page, server.setupCode());
  await page.getByRole("textbox", { name: "Message" }).fill("hello");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect.poll(() => page.url()).toMatch(/#\/c\/[\w-]+/);
  const conversation = /#\/c\/([\w-]+)/.exec(page.url())?.[1] ?? "";
  expect(conversation).not.toBe("");
  await page.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/workspaces"; });
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.evaluate((id) => (globalThis as unknown as { newharnessDesktop: { call(name: string, args: unknown): Promise<unknown> } }).newharnessDesktop.call("notify", { title: "Done", body: "", conversationId: id }), conversation);
  await running.evaluate(() => { (globalThis as unknown as { notices: { emit(name: string): void }[] }).notices.at(-1)?.emit("click"); });
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  expect(page.url()).toContain(conversation);
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await server.stop();
});
