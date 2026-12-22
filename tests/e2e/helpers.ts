import { expect, type Page, test as base } from "@playwright/test";
import { FakeModel, type Script } from "../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

export const password = "correct horse battery";
export const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/** A fresh server per test. Fails the test on any script error, policy violation or request to another host. */
export const test = base.extend<{ server: TestServer; script: (script: Script) => void; admin: Page; hostile: boolean; saysWindow: boolean }>({
  /** Set for tests whose page is meant to be blocked; they check for themselves that nothing got out. */
  hostile: [false, { option: true }],
  /** Off for a model program that does not say how large its window is. */
  saysWindow: [true, { option: true }],
  server: async ({ saysWindow }, use) => {
    const model = new FakeModel(() => ({ text: "Hello from the model." }));
    if (!saysWindow) model.contextSize = undefined as never;
    const server = await startTestServer({ model });
    await use(server);
    await server.stop();
  },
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
export { expect };
export const send = async (page: Page, text: string) => { await box(page).fill(text); await page.keyboard.press("Enter"); };
export const confirmPassword = async (page: Page) => { const field = page.locator("dialog input[type=password]").last(); await field.fill(password); await page.keyboard.press("Enter"); };
