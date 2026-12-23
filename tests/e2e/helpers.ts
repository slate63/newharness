import { expect, type Page, test as base } from "@playwright/test";
import { FakeModel, type Script } from "../fixtures/fake-model.ts";
import { FakeWeb } from "../fixtures/fake-web.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

export const password = "correct horse battery";
export const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

async function serve(saysWindow: boolean, web: FakeWeb | undefined, use: (server: TestServer) => Promise<void>): Promise<void> {
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  if (!saysWindow) model.contextSize = undefined as never;
  const server = await startTestServer({ model, ...(web && { web }) });
  await use(server);
  await server.stop();
}

/** A fresh server per test. Fails the test on any script error, policy violation or request to another host. */
export const test = base.extend<{ server: TestServer; script: (script: Script) => void; admin: Page; hostile: boolean; saysWindow: boolean }>({
  /** Set for tests whose page is meant to be blocked; they check for themselves that nothing got out. */
  hostile: [false, { option: true }],
  /** Off for a model program that does not say how large its window is. */
  saysWindow: [true, { option: true }],
  /**
   * On a narrow window, what lay over the screen gives back its step in the history once it is closed. A reload in the very moment of that step is
   * broken off by the browser, and then nothing was loaded anew. No person is that fast, so it is asked for once more.
   */
  page: async ({ page }, use) => {
    const reload = page.reload.bind(page);
    page.reload = async (options) => {
      try { return await reload(options); } catch (error) {
        if (!/ERR_ABORTED|NS_BINDING_ABORTED/.test(String(error))) throw error;
        return reload(options);
      }
    };
    await use(page);
  },
  server: ({ saysWindow }, use) => serve(saysWindow, undefined, use),
  script: async ({ server }, use) => { await use((script) => { server.model.script = script; }); },
  admin: async ({ page, server, hostile }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
    page.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) problems.push(message.text()); });
    page.on("request", (request) => { if (!/^(blob:|data:|about:)/.test(request.url()) && new URL(request.url()).host !== `localhost:${server.port}`) problems.push(`outside request: ${request.url()}`); });
    await page.goto(`http://localhost:${server.port}/`);
    await page.getByLabel(/setup code/i).fill(server.setupCode());
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeVisible();
    await use(page);
    if (!hostile) expect(problems).toEqual([]);
  },
});
/** The same with a pretended web in place of the internet. A site is there once the test adds it, and nothing leaves this computer. */
export const testWithWeb = test.extend<{ web: FakeWeb }>({
  // oxlint-disable-next-line no-empty-pattern
  web: async ({}, use) => { await use(new FakeWeb()); },
  server: ({ saysWindow, web }, use) => serve(saysWindow, web, use),
});
export { expect };
export const send = async (page: Page, text: string) => { await box(page).fill(text); await page.keyboard.press("Enter"); };
export const confirmPassword = async (page: Page) => { const field = page.locator("dialog input[type=password]").last(); await field.fill(password); await page.keyboard.press("Enter"); };
