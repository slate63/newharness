// TEMPORARY: where a page could ask for devices. In an earlier commit the same looks found them all.
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { FakeModel } from "../fixtures/fake-model.ts";
import { startTestServer } from "../fixtures/server.ts";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, ownPage, signUp } from "./launch.ts";

type World = { navigator: object & { mediaDevices?: { getUserMedia?: unknown } }; isSecureContext: boolean; origin: string };
/** What leads to devices and is there. */
const look = () => {
  const world = globalThis as unknown as World & Record<string, unknown>;
  const ways = ["bluetooth", "serial", "hid", "usb"].filter((name) => name in world.navigator), types = ["Bluetooth", "Serial", "HID", "USB", "SerialPort", "USBDevice"].filter((name) => name in world);
  return { ways: [...ways, ...types], speaks: typeof world.navigator.mediaDevices?.getUserMedia, isSecureContext: world.isSecureContext, origin: world.origin };
};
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

test("no page, no frame and no worker has a way to devices", async () => {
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
    for (const [id, { ways, isSecureContext }] of Object.entries(found)) { expect(isSecureContext || id === "data", id).toBe(true); expect(ways, `${name} ${id}`).toEqual([]); }
    // A worker has a list of its own.
    const inWorker = await page.evaluate(() => new Promise((done) => { const { Worker, Blob, URL } = globalThis as unknown as { Worker: new (from: string) => { onmessage: (event: { data: unknown }) => void }; Blob: new (parts: string[]) => object; URL: { createObjectURL(of: object): string } }; new Worker(URL.createObjectURL(new Blob(["postMessage([['bluetooth','serial','hid','usb'].filter((name) => name in navigator), isSecureContext])"]))).onmessage = ({ data }) => done(data); }));
    expect(inWorker).toEqual([[], true]);
    expect(found.page?.speaks).toBe("function");
    // The frame of the other site really is in another process.
    expect(new Set(await running.evaluate(({ BrowserWindow }, isSmall) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http") && each.webContents.getURL().includes("view=quick") === isSmall)?.webContents.mainFrame.framesInSubtree.map((frame) => frame.processId) ?? [], name === "quick")).size).toBeGreaterThan(1);
  }
  console.log("DEVICES switch", await running.evaluate(({ app }) => app.commandLine.getSwitchValue("disable-blink-features")));
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  other.stop(); server.stop();
});

test("a page that the model wrote has none either", async () => {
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
  let looked = 0;
  for (const frame of frames) {
    const found = await Promise.race([frame.evaluate(look), new Promise<null>((done) => { setTimeout(() => done(null), 5000); })]).catch((error: unknown) => String(error).slice(0, 200));
    console.log("DEVICES model", process.platform, frame.url(), JSON.stringify(found));
    if (found && typeof found === "object") { looked++; expect(found.isSecureContext).toBe(true); expect(found.ways).toEqual([]); }
  }
  expect(looked).toBeGreaterThan(0);
  await main.screenshot({ path: join("test-results/desktop", `model-page-${process.platform}.png`) });
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  await server.stop();
});

test("what was given with the start stays beside it", async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { args: ["--disable-blink-features=WebCodecs"] });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  expect(await running.evaluate(({ app }) => app.commandLine.getSwitchValue("disable-blink-features"))).toBe("WebCodecs,WebBluetooth,Serial,WebHID,WebUSB");
  expect((await page.evaluate(look)).ways).toEqual([]);
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  server.stop();
});

test("the microphone is refused as before, and works once the app allows it", async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { args: ["--use-fake-device-for-media-stream"] });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  const speak = () => page.evaluate(async () => { const { navigator } = globalThis as unknown as { navigator: { mediaDevices: { getUserMedia(options: object): Promise<{ getAudioTracks(): { readyState: string }[] }> } } }; try { return (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks().map(({ readyState }) => readyState); } catch (error) { return (error as Error).name; } });
  expect(await speak()).toBe("NotAllowedError");
  // The app does not allow it yet. Here it does, to show that nothing which speaking needs was taken away.
  await running.evaluate(({ session }) => { const own = session.fromPartition("persist:server"); own.setPermissionRequestHandler((_contents, _permission, answer) => answer(true)); own.setPermissionCheckHandler(() => true); });
  const said = await speak();
  console.log("MICROPHONE", process.platform, JSON.stringify(said));
  expect(said).toEqual(["live"]);
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  server.stop();
});
