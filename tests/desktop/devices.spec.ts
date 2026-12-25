// TEMPORARY: where a page could ask for a Bluetooth device. NH_BEFORE is set for the app before the change, where it must be found, or this check would show nothing.
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { FakeModel } from "../fixtures/fake-model.ts";
import { startTestServer } from "../fixtures/server.ts";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, ownPage, signUp } from "./launch.ts";

const wanted = process.env.NH_BEFORE ? "object" : "undefined";
type World = { navigator: { bluetooth?: unknown }; isSecureContext: boolean; origin: string; Bluetooth?: unknown };
const look = () => { const { navigator, isSecureContext, origin, Bluetooth } = globalThis as unknown as World; return { bluetooth: typeof navigator.bluetooth, type: typeof Bluetooth, isSecureContext, origin }; };
const openQuick = async (running: ElectronApplication, address: string): Promise<Page> => {
  await running.evaluate(({ Menu }) => { const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => items.find(({ label }) => label.startsWith("Key from")) ?? items.map(({ submenu }) => submenu && find(submenu.items)).find(Boolean); find(Menu.getApplicationMenu()?.items ?? [])?.click(); });
  const keys = await ownPage(running, "key");
  console.log("DEVICES own window", JSON.stringify(await keys.evaluate(look)));
  await keys.waitForTimeout(700);
  await keys.locator("#keys").press("Control+Shift+K");
  await expect(keys.locator("#keys")).toHaveValue(/K$/);
  await running.evaluate(() => { Object.values((globalThis as unknown as { keys: { held: Record<string, () => void> } }).keys.held)[0]?.(); });
  await expect.poll(() => running.windows().some((page) => page.url().startsWith(address) && page.url().includes("view=quick"))).toBe(true);
  return running.windows().find((page) => page.url().includes("view=quick")) as Page;
};

test("no page and no frame has Web Bluetooth", async () => {
  const other = await hostileServer(), server = await hostileServer();
  // Another site, and so another process, that counts as safe like the first.
  const panel = `http://127.0.0.1:${other.port}`, address = `http://localhost:${server.port}`;
  const running = await launch(address, { panel });
  const main = await mainPage(running), quick = await openQuick(running, address);
  for (const [name, page] of [["main", main], ["quick", quick]] as const) {
    await expect(page.getByText("hostile page")).toBeVisible();
    await page.evaluate((frames) => {
      const { document } = globalThis as unknown as { document: { createElement(tag: string): Record<string, unknown> & { setAttribute(key: string, value: string): void }; body: { append(each: unknown): void } } };
      for (const [id, src, sandbox] of frames) { const frame = document.createElement("iframe"); frame.name = id; frame.allow = "bluetooth *"; if (sandbox) frame.setAttribute("sandbox", sandbox); frame.src = src; document.body.append(frame); }
    }, [["same", "/empty"], ["panel", `${panel}/panel/x`], ["model", `${panel}/panel/y`, "allow-scripts"], ["blank", "about:blank"], ["data", "data:text/html,x"]] as [string, string, string?][]);
    await page.waitForTimeout(2000);
    const found: Record<string, ReturnType<typeof look>> = { page: await page.evaluate(look) };
    for (const id of ["same", "panel", "model", "blank", "data"]) found[id] = await page.frame({ name: id })!.evaluate(look);
    console.log("DEVICES", process.platform, name, JSON.stringify(found));
    expect(found.panel?.origin).toBe(panel);
    expect(found.model?.origin).toBe("null");
    for (const [id, { bluetooth, isSecureContext }] of Object.entries(found)) { expect(isSecureContext || id === "data", id).toBe(true); expect(bluetooth, `${name} ${id}`).toBe(isSecureContext ? wanted : "undefined"); }
    // The frame of the other site really is in another process.
    expect(new Set(await running.evaluate(({ BrowserWindow }, isSmall) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http") && each.webContents.getURL().includes("view=quick") === isSmall)?.webContents.mainFrame.framesInSubtree.map((frame) => frame.processId) ?? [], name === "quick")).size).toBeGreaterThan(1);
  }
  console.log("DEVICES switch", await running.evaluate(({ app }) => app.commandLine.getSwitchValue("disable-blink-features")));
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  other.stop(); server.stop();
});

test("a page that the model wrote has no Web Bluetooth", async () => {
  const model = new FakeModel((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "html", title: "Item", content: "<h1>Heading</h1><script>document.title = 'ran'</script>" } }] }));
  const server = await startTestServer({ model }), address = `http://localhost:${server.port}`;
  const running = await launch(address);
  const main = await mainPage(running);
  await signUp(running, main, server.setupCode());
  await main.getByRole("textbox", { name: "Message" }).fill("make it");
  await main.keyboard.press("Enter");
  await expect(main.getByRole("article").getByText("Here it is.")).toBeVisible();
  await main.waitForTimeout(3000);
  const frames = main.frames().slice(1);
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames) {
    const found = await Promise.race([frame.evaluate(look), new Promise<null>((done) => { setTimeout(() => done(null), 5000); })]).catch((error: unknown) => String(error).slice(0, 200));
    console.log("DEVICES model", process.platform, frame.url(), JSON.stringify(found));
    if (found && typeof found === "object") expect(found.bluetooth).toBe(found.isSecureContext ? wanted : "undefined");
  }
  await main.screenshot({ path: join("test-results/desktop", `model-page-${process.platform}.png`) });
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await server.stop();
});

test("what was given with the start stays beside it", async () => {
  test.skip(wanted === "object", "nothing was changed yet");
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { args: ["--disable-blink-features=WebUSB"] });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  expect(await running.evaluate(({ app }) => app.commandLine.getSwitchValue("disable-blink-features"))).toBe("WebUSB,WebBluetooth");
  expect(await page.evaluate(() => { const { navigator } = globalThis as unknown as { navigator: Record<string, unknown> }; return [typeof navigator.usb, typeof navigator.bluetooth]; })).toEqual(["undefined", "undefined"]);
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  server.stop();
});
