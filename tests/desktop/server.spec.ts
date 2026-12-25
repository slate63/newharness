import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { box, password, send } from "../e2e/helpers.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { startTestServer } from "../fixtures/server.ts";
import { machine } from "./hostile.ts";
import { launch, seenBy } from "./launch.ts";

const make = (content: string) => ({ calls: [{ name: "panel", args: { action: "create", type: "html", title: "Item", content } }] });

async function use(running: ElectronApplication, page: Page, model: FakeModel, setupCode: string): Promise<void> {
  page.on("console", (message) => console.log("CONSOLE", message.text().slice(0, 300)));
  page.on("requestfailed", (request) => console.log("FAILED", request.url(), request.failure()?.errorText));
  page.on("framenavigated", (frame) => console.log("NAVIGATED", frame.url().slice(0, 100)));
  await page.getByLabel(/setup code/i).fill(setupCode);
  await page.getByLabel(/^username/i).fill("ada");
  const fields = page.locator("input[type=password]");
  for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeVisible().catch(async (error: unknown) => { console.log("PAGE", page.url(), await page.locator("input").evaluateAll((all) => all.map((each) => `${(each as unknown as { type: string }).type} ${(each as unknown as { value: string }).value.length}`)), await page.locator("[role=alert]").allInnerTexts()); await page.keyboard.press("Enter"); await page.waitForTimeout(3000); console.log("AGAIN", await box(page).count()); throw error; });

  const folder = mkdtempSync(join(tmpdir(), "nh-files-")), file = join(folder, "report.csv");
  writeFileSync(file, "a,b\n1,2\n");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^Attach files/ }).first().click();
  const item = page.getByRole("menuitem", { name: /^Attach files/ });
  if (await item.isVisible({ timeout: 1000 }).catch(() => false)) await item.click();
  await (await chooser).setFiles(file);
  await expect(page.locator(".composer").getByRole("list", { name: "Attached files" })).toContainText("report.csv");

  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : make("<!doctype html><h1>Page heading</h1><script>document.body.append('script ran')</script>"));
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await expect(page.frameLocator("iframe").getByText("Page heading").first()).toBeVisible();
  console.log("SCRIPTS IN ITEMS", await page.frameLocator("iframe").getByText("script ran").count());

  await running.evaluate(({ session }, to) => { session.fromPartition("persist:server").on("will-download", (event, item) => { if (!event.defaultPrevented) item.setSavePath(`${to}/${item.getFilename()}`); }); }, folder);
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await page.getByRole("menuitem", { name: "Web page", exact: true }).click();
  await expect.poll(() => existsSync(join(folder, "Item.html")) && readFileSync(join(folder, "Item.html"), "utf8")).toContain("Page heading");
  await page.getByRole("button", { name: /More for A short title/ }).click();
  await page.getByRole("menuitem", { name: "Export as Markdown" }).click();
  await expect.poll(() => existsSync(join(folder, "A short title.md"))).toBe(true);
  await page.reload();
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
}

test("the real server over plain HTTP: sign in, chat, attach, side panel, download, and signed in again after a restart", async () => {
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  const server = await startTestServer({ model, env: { NH_BIND: "0.0.0.0" } });
  const address = `http://${machine}:${server.port}`, folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  const running = await launch(address, { folder });
  await use(running, await running.firstWindow(), model, server.setupCode());
  console.log("SEEN", JSON.stringify(await seenBy(running)));
  await running.close();
  const again = await launch(address, { folder });
  await expect(box(await again.firstWindow())).toBeVisible();
  await again.close();
  await server.stop();
  // Nobody answers any more.
  process.env.NH_FAILED = "1";
  const alone = await launch(address, { folder }).catch(() => undefined);
  if (alone) await alone.waitForEvent("close", { timeout: 20_000 }).catch((error: unknown) => { if (!/closed/.test(String(error))) throw error; });
  delete process.env.NH_FAILED;
});

test("the real server with a side panel at an address of its own", async () => {
  const base = 20_000 + (process.pid % 120) * 100;
  let port = base;
  while (existsSync(join(tmpdir(), `nh-port-${port}`))) port++;
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  const panel = `http://${machine}:${port}`, address = `http://localhost:${port}`;
  const server = await startTestServer({ model, env: { NH_BIND: "0.0.0.0", NH_PUBLIC_URL: address, NH_PANEL_URL: panel } });
  expect(server.port).toBe(port);
  const folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  // After a yes the app ends by itself, in order to start again.
  await launch(address, { folder, answer: 0 }).catch(() => undefined);
  await expect.poll(() => JSON.parse(readFileSync(join(folder, "server.json"), "utf8")) as unknown).toEqual({ address, panel });
  await new Promise((done) => setTimeout(done, 2000));
  const running = await launch(address, { folder });
  await use(running, await running.firstWindow(), model, server.setupCode());
  expect((await seenBy(running)).questions).toEqual([]);
  await running.close();
  await server.stop();
});
