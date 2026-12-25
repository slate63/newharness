// TEMPORARY: a key from anywhere, the small window it opens, and what a hostile page in it can do.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { nameKeys, readKeys } from "../../apps/desktop/src/quick-keys.ts";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { startTestServer } from "../fixtures/server.ts";
import { hostileServer } from "./hostile.ts";
import { asked, launch, mainPage, ownPage, seenBy, signUp, startAgain } from "./launch.ts";

const isLinux = process.platform === "linux", isMac = process.platform === "darwin";
const accelerator = "Control+Shift+K", chosen = { code: "KeyK", letter: "K", control: true, alt: false, shift: true, meta: false };
type Keys = { asked: string[]; held: Record<string, () => void>; fired?: number };
const keysOf = (running: ElectronApplication) => running.evaluate(() => { const { asked: all, held, fired } = (globalThis as unknown as { keys: Keys }).keys; return { asked: all, held: Object.keys(held), fired: fired ?? 0 }; });
/** The keys, pressed for the whole system where that can be done here. */
const pressKeys = async (running: ElectronApplication, how: "system" | "played" = "played"): Promise<void> => {
  if (how === "system" && isLinux) execFileSync("xdotool", ["key", "ctrl+shift+k"]);
  else if (how === "system" && isMac) { const { status, stderr } = spawnSync("osascript", ["-e", 'tell application "System Events" to key code 40 using {control down, shift down}'], { encoding: "utf8", timeout: 20_000 }); console.log("OSASCRIPT", status, stderr); }
  else await running.evaluate((_electronModule, name) => { (globalThis as unknown as { keys: Keys }).keys.held[name]?.(); }, accelerator);
};
type Look = { url: string; isVisible: boolean; isFocused: boolean; isOnTop: boolean };
const windows = (running: ElectronApplication): Promise<Look[]> => running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((each) => ({ url: each.webContents.getURL(), isVisible: each.isVisible(), isFocused: each.isFocused(), isOnTop: each.isAlwaysOnTop() })));
const isQuick = (url: string) => url.includes("view=quick");
const quickLook = async (running: ElectronApplication) => (await windows(running)).find(({ url }) => isQuick(url));
const quickPage = async (running: ElectronApplication): Promise<Page> => {
  await expect.poll(() => running.windows().some((page) => isQuick(page.url()))).toBe(true);
  await expect.poll(async () => (await quickLook(running))?.isVisible).toBe(true);
  return running.windows().findLast((page) => isQuick(page.url()) && !page.isClosed()) as Page;
};
const menu = (running: ElectronApplication, label: string) => running.evaluate(({ Menu }, name) => {
  const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => { for (const item of items) { if (item.label === name) return item; const inner = item.submenu && find(item.submenu.items); if (inner) return inner; } return undefined; };
  const item = find(Menu.getApplicationMenu()?.items ?? []);
  if (!item) throw new Error("not in the menu");
  item.click();
}, label);
const folderWith = (address: string, key: unknown = chosen) => { const folder = mkdtempSync(join(tmpdir(), "nh-app-")); writeFileSync(join(folder, "settings.json"), JSON.stringify({ key, other: "kept" })); writeFileSync(join(folder, "server.json"), JSON.stringify({ address, panel: address })); return folder; };
const settings = (folder: string) => JSON.parse(readFileSync(join(folder, "settings.json"), "utf8")) as Record<string, unknown>;
const escape = async (running: ElectronApplication, page: Page) => { if (isLinux) execFileSync("xdotool", ["key", "Escape"]); else if (isMac) execFileSync("osascript", ["-e", 'tell application "System Events" to key code 53'], { timeout: 20_000 }); else await page.keyboard.press("Escape"); await expect.poll(async () => (await quickLook(running))?.isVisible).toBe(false); };
const exit = (running: ElectronApplication) => running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);

test("which keys can be chosen", () => {
  const keys = (text: string) => { const parts = text.split("+"), last = parts.at(-1) ?? ""; return { code: /^[A-Z]$/.test(last) ? `Key${last}` : /^\d$/.test(last) ? `Digit${last}` : last, letter: last.slice(0, 1), control: parts.includes("Ctrl"), alt: parts.includes("Alt"), shift: parts.includes("Shift"), meta: parts.includes("Meta") }; };
  for (const no of ["K", "Shift+K", "Alt+K", "Ctrl+K", "Meta+C", "Alt+Shift+K", "1", "Shift+1", "Alt+1", "Space", "Shift+Space", "F5", "Enter", "Ctrl+Shift+Enter", "Ctrl+Shift+Escape", "Ctrl+Shift+Tab", "Ctrl+Alt+Delete", "Ctrl+Shift+Backspace", "Ctrl+Shift+ArrowUp", "F25", "F0", "Ctrl+Shift+F99"]) for (const system of ["darwin", "linux", "win32"] as const) expect(nameKeys(keys(no), system), `${no} ${system}`).toBeUndefined();
  for (const [yes, wanted] of [["Ctrl+Shift+K", "Control+Shift+K"], ["Meta+Shift+K", "Shift+Super+K"], ["Alt+Space", "Alt+Space"], ["Ctrl+Space", "Control+Space"], ["Shift+F5", "Shift+F5"], ["Ctrl+Shift+7", "Control+Shift+7"]] as const) for (const system of ["darwin", "linux", "win32"] as const) expect(nameKeys(keys(yes), system)?.accelerator).toBe(wanted);
  expect([nameKeys(keys("Ctrl+Alt+E"), "win32"), nameKeys(keys("Ctrl+Alt+E"), "linux")?.label, nameKeys(keys("Ctrl+Alt+E"), "darwin")?.label]).toEqual([undefined, "Ctrl+Alt+E", "Control+Option+E"]);
  // The letter of a German keyboard: macOS is told the place, Linux the letter, and the person sees the letter.
  const z = { ...chosen, code: "KeyY", letter: "Z" };
  expect([nameKeys(z, "darwin"), nameKeys(z, "linux")]).toEqual([{ accelerator: "Control+Shift+Y", label: "Control+Shift+Z" }, { accelerator: "Control+Shift+Z", label: "Ctrl+Shift+Z" }]);
  for (const wrong of [null, "Control+Shift+K", {}, [], { ...chosen, control: 1 }, { ...chosen, code: undefined }]) expect(readKeys(wrong)).toBeUndefined();
  for (const wrong of ["KeyK+Escape", "Key", "KeyKK", "keyK"]) expect(nameKeys({ ...chosen, code: wrong }, "linux"), wrong).toBeUndefined();
  expect(nameKeys({ ...chosen, letter: "+" }, "linux")).toBeUndefined();
});

test("there is no key until the person presses one, and it goes when it is switched off and when the app ends", async () => {
  const server = await hostileServer(), address = `http://localhost:${server.port}`, folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  const running = await launch(address, { folder });
  await mainPage(running);
  await pressKeys(running, "system");
  await new Promise((done) => { setTimeout(done, 800); });
  expect(await keysOf(running)).toEqual({ asked: [], held: [], fired: 0 });
  expect(existsSync(join(folder, "settings.json"))).toBe(false);
  await menu(running, "Key from anywhere…");
  const page = await ownPage(running, "key"), field = page.locator("#keys");
  await page.waitForTimeout(700);
  await expect(field).toHaveValue("No keys");
  await page.screenshot({ path: `test-results/desktop/key-${process.platform}.png` });
  for (const wrong of ["k", "Shift+K", "Control+K", "F5", "Enter", "Space", "Shift+Space", "Alt+K", "Control+Shift+Enter", "Control+Shift+ArrowUp"]) {
    await field.press(wrong);
    await expect(page.locator("#problem"), wrong).toContainText("would be missing when you type");
    await expect(field).toHaveValue("No keys");
  }
  await page.screenshot({ path: `test-results/desktop/key-refused-${process.platform}.png` });
  expect(await keysOf(running)).toEqual({ asked: [], held: [], fired: 0 });
  expect(existsSync(join(folder, "settings.json"))).toBe(false);
  await field.press("Control+Shift+K");
  await expect(field).toHaveValue(isMac ? "Control+Shift+K" : "Ctrl+Shift+K");
  await expect(page.locator("#problem")).toBeEmpty();
  expect(await keysOf(running)).toEqual({ asked: [accelerator], held: [accelerator], fired: 0 });
  expect(settings(folder)).toEqual({ key: chosen });
  // One that is refused leaves the old ones.
  await field.press("k");
  await expect(page.locator("#problem")).not.toBeEmpty();
  expect((await keysOf(running)).held).toEqual([accelerator]);
  await field.press("Control+Shift+L");
  expect((await keysOf(running)).held).toEqual(["Control+Shift+L"]);
  await field.press("Control+Shift+K");
  await page.getByRole("button", { name: "Done" }).click({ noWaitAfter: true }).catch(() => undefined);
  await expect.poll(() => page.isClosed()).toBe(true);
  expect((await keysOf(running)).held).toEqual([accelerator]);
  await running.close();

  const again = await launch(address, { folder });
  await mainPage(again);
  await expect.poll(async () => (await keysOf(again)).held).toEqual([accelerator]);
  await menu(again, "Key from anywhere…");
  const second = await ownPage(again, "key");
  await second.waitForTimeout(700);
  await expect(second.locator("#keys")).toHaveValue(/Shift\+K$/);
  await second.getByRole("button", { name: "Switch off" }).click();
  await expect(second.locator("#keys")).toHaveValue("No keys");
  expect((await keysOf(again)).held).toEqual([]);
  expect(await again.evaluate(({ globalShortcut }, name) => globalShortcut.isRegistered(name), accelerator)).toBe(false);
  expect(settings(folder)).toEqual({ key: null });
  await again.close();
  server.stop();
});

test("a damaged or dangerous file gives no key", async () => {
  const server = await hostileServer(), address = `http://localhost:${server.port}`;
  for (const key of ["Control+Shift+K", { ...chosen, control: false, shift: false }, { ...chosen, code: "Enter" }, { ...chosen, meta: "yes" }]) {
    const running = await launch(address, { folder: folderWith(address, key) });
    await mainPage(running);
    await new Promise((done) => { setTimeout(done, 500); });
    expect((await keysOf(running)).asked).toEqual([]);
    await exit(running);
  }
  server.stop();
});

test("keys that another program has", async () => {
  const server = await hostileServer(), address = `http://localhost:${server.port}`;
  const taker = await _electron.launch({ executablePath: (await import("node:module")).createRequire(join(import.meta.dirname, "../../apps/desktop/package.json"))("electron") as string, args: [join(import.meta.dirname, "taker"), `--user-data-dir=${mkdtempSync(join(tmpdir(), "nh-taker-"))}`] });
  await expect.poll(() => taker.evaluate(() => typeof (globalThis as unknown as { take?: unknown }).take)).toBe("function");
  const take = () => taker.evaluate((_all, name) => (globalThis as unknown as { take(name: string): boolean }).take(name), accelerator);
  expect(await take()).toBe(true);
  const real = await launch(address, {});
  await mainPage(real);
  const isRefused = !(await real.evaluate(({ globalShortcut }, name) => { const got = globalShortcut.register(name, () => undefined); if (got) globalShortcut.unregister(name); return got; }, accelerator));
  console.log("TAKEN BY ANOTHER PROGRAM", process.platform, "the system says so:", isRefused);
  if (isLinux) expect(isRefused).toBe(true);
  await real.evaluate(() => { (globalThis as unknown as { keys: Keys }).keys.asked.length = 0; });
  await exit(real);

  // Where the system does not say it, the answer is played.
  const running = await launch(address, { env: isRefused ? {} : { NH_TAKEN: accelerator } });
  await mainPage(running);
  await menu(running, "Key from anywhere…");
  const page = await ownPage(running, "key");
  await page.waitForTimeout(700);
  await page.locator("#keys").press("Control+Shift+K");
  await expect(page.locator("#problem")).toHaveText("Another program uses these keys.");
  await expect(page.locator("#keys")).toHaveValue("No keys");
  await page.screenshot({ path: `test-results/desktop/key-taken-${process.platform}.png` });
  expect((await keysOf(running)).held).toEqual([]);
  await exit(running);

  // They were free when they were chosen, and are not at this start: the person hears it.
  const later = await launch(address, { folder: folderWith(address), env: isRefused ? {} : { NH_TAKEN: accelerator } });
  await expect((await ownPage(later, "key")).locator("#problem")).toHaveText("Another program uses these keys.");
  await exit(later);
  await taker.evaluate(({ globalShortcut }) => globalShortcut.unregisterAll());
  // An app that has ended holds nothing.
  const last = await launch(address, { folder: folderWith(address) });
  await mainPage(last);
  await expect.poll(async () => (await keysOf(last)).held).toEqual([accelerator]);
  console.log("WHILE THE APP HAS THEM another program gets them:", await take());
  await taker.evaluate(({ globalShortcut }) => globalShortcut.unregisterAll());
  await last.close();
  expect(await take()).toBe(true);
  await exit(taker);
  server.stop();
});

/** Another account, made the way an invitation makes one. */
async function addBob(port: number): Promise<void> {
  const ada = new TestClient(port), bob = new TestClient(port);
  await ada.signIn("signin", { username: "ada", password: "correct horse battery" });
  await ada.connect();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  expect(await bob.signIn("invitation", { code, username: "bob", password: "correct horse battery" })).toMatchObject({ state: "signed-in" });
  ada.close();
}
test("the real server: ask, hide, come back, open in the window, sign out, and end", async () => {
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  const server = await startTestServer({ model }), address = `http://localhost:${server.port}`, folder = folderWith(address);
  let running = await launch(address, { folder });
  const main = await mainPage(running);
  await signUp(running, main, server.setupCode());
  // The person is in another program.
  const taker = await _electron.launch({ executablePath: running.process().spawnfile, args: [join(import.meta.dirname, "taker"), `--user-data-dir=${mkdtempSync(join(tmpdir(), "nh-taker-"))}`] });
  await expect.poll(() => taker.evaluate(() => typeof (globalThis as unknown as { take?: unknown }).take)).toBe("function");
  await taker.evaluate(({ app, BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.focus(); app.focus({ steal: true }); });
  await new Promise((done) => { setTimeout(done, 1000); });
  const activeBefore = await running.evaluate(() => (globalThis as unknown as { seen: { active: number } }).seen.active);
  await pressKeys(running, "system");
  await new Promise((done) => { setTimeout(done, 2500); });
  const { fired } = await keysOf(running);
  console.log("SYSTEM KEY", process.platform, "fired", fired, JSON.stringify(await windows(running)), "app became active", (await running.evaluate(() => (globalThis as unknown as { seen: { active: number } }).seen.active)) - activeBefore);
  if (isLinux) expect(fired).toBe(1);
  if (!fired) await pressKeys(running);
  const page = await quickPage(running), box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeFocused({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  expect((await quickLook(running))?.isOnTop).toBe(false);
  if (isLinux) execFileSync("xdotool", ["type", "--delay", "30", "a half written question"]); else await box.fill("a half written question");
  await expect(box).toHaveValue("a half written question");
  await page.screenshot({ path: `test-results/desktop/quick-new-${process.platform}.png` });
  if (fired && isMac) { const said = spawnSync("osascript", ["-e", 'tell application "System Events" to key code 53'], { encoding: "utf8", timeout: 20_000 }); await page.waitForTimeout(1000); console.log("MAC ESCAPE", said.status, JSON.stringify(await quickLook(running)), "the other program has the keyboard:", await taker.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFocused())); }
  if ((await quickLook(running))?.isVisible) await escape(running, page);
  if (isLinux) { await page.waitForTimeout(500); console.log("AFTER ESCAPE the other program has the keyboard:", await taker.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFocused())); }
  await pressKeys(running);
  expect(await quickPage(running)).toBe(page);
  await expect(box).toHaveValue("a half written question");
  await expect(box).toBeFocused();
  // Closing it is no more than hiding it.
  await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes("view=quick"))?.close(); });
  await expect.poll(async () => (await quickLook(running))?.isVisible).toBe(false);
  await pressKeys(running);
  await expect(box).toHaveValue("a half written question");
  // The menu for the model closes and the window hides.
  await box.press("Enter");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await page.screenshot({ path: `test-results/desktop/quick-reply-${process.platform}.png` });
  expect(await main.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash)).not.toContain("/c/");
  const hash = await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash);
  await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes("view=quick"))?.focus(); });
  await page.getByRole("button", { name: "Open in the window" }).click();
  await expect(main.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  expect(await main.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash)).toBe(hash);
  await expect.poll(async () => (await windows(running)).map(({ url, isVisible, isFocused }) => [isQuick(url), isVisible, isFocused]).sort()).toEqual([[false, true, true], [true, false, false]]);
  await pressKeys(running);
  await expect(page.getByText("What are you working on?")).toBeVisible();
  // Signed out in the main window, through its own button, once while the small one is hidden and once while it is in sight.
  await addBob(server.port);
  const everything = () => page.evaluate(() => { const { document } = globalThis as unknown as { document: { documentElement: { outerHTML: string }; querySelectorAll(names: string): Iterable<{ value: string }> } }; return document.documentElement.outerHTML + [...document.querySelectorAll("input, textarea")].map((field) => field.value).join(" "); });
  const signIn = async (name: string) => {
    await main.getByLabel(/^username/i).fill(name);
    await main.locator("input[type=password]").fill("correct horse battery");
    await main.getByRole("button", { name: "Sign in", exact: true }).click();
    // The main window is still at the settings, where the sign-out button is.
    await expect(main.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await main.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/new"; });
    await expect(main.getByRole("textbox", { name: "Message" })).toBeVisible();
  };
  const mine = ["question of ada", "Hello from the model.", "unsent text of ada"];
  for (const isHidden of [true, false]) {
    if (!(await quickLook(running))?.isVisible) await pressKeys(running);
    await box.fill("question of ada");
    await box.press("Enter");
    await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
    await box.fill("unsent text of ada");
    for (const each of mine) expect(await everything()).toContain(each);
    if (isHidden) await escape(running, page);
    const cookie = await running.evaluate(async ({ session }) => (await session.fromPartition("persist:server").cookies.get({})).map(({ name, value }) => `${name}=${value}`).join("; "));
    const state = async () => ((await (await fetch(`${address}/api/session`, { headers: { cookie } })).json()) as { state: string }).state;
    expect(await state()).toBe("signed-in");
    await main.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/settings"; });
    await main.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(main.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    expect(await state()).toBe("signed-out");
    expect((await quickLook(running))?.isVisible).toBe(!isHidden);
    // Already gone while it is hidden, and not only once somebody looks.
    await expect.poll(async () => { const all = await everything(); return mine.filter((each) => all.includes(each)); }).toEqual([]);
    if (isHidden) await pressKeys(running);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    expect(page.url()).not.toContain("/c/");
    await page.screenshot({ path: `test-results/desktop/quick-signed-out-${isHidden ? "hidden" : "seen"}-${process.platform}.png` });
    await escape(running, page);
    // Another person signs in, in the main window.
    await signIn("bob");
    await pressKeys(running);
    await expect(box).toBeVisible();
    await expect(box).toHaveValue("");
    await page.waitForTimeout(1000);
    const all = await everything();
    expect(mine.filter((each) => all.includes(each))).toEqual([]);
    expect(page.url()).not.toContain("/c/");
    await escape(running, page);
    await main.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/settings"; });
    await main.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(main.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await signIn("ada");
  }
  await pressKeys(running);
  await expect(box).toBeVisible();
  await expect(box).toHaveValue("");

  // The server goes away while the text stands there.
  await box.fill("still here");
  await escape(running, page);
  await server.stop();
  await pressKeys(running);
  await expect(page.getByText(/connection|reach/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(box).toHaveValue("still here");
  await escape(running, page);
  // Closing the main window ends the app, although the small one is only hidden.
  const ended = running.waitForEvent("close");
  await running.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows().find((each) => !each.webContents.getURL().includes("view=quick"))?.close()); });
  await ended;
  expect(await taker.evaluate((_all, name) => (globalThis as unknown as { take(name: string): boolean }).take(name), accelerator)).toBe(true);
  await exit(taker);

  // No server at the first press: the main window says so.
  running = await launch(address, { folder });
  await ownPage(running, "address");
  await pressKeys(running);
  // The empty small window goes, and the one that asks for the address is there.
  await expect.poll(async () => (await windows(running)).length, { timeout: 15_000 }).toBe(2);
  expect((await windows(running)).some(({ url, isVisible }) => isVisible && url.endsWith("address.html"))).toBe(true);
  console.log("NO SERVER", process.platform, JSON.stringify(await windows(running)));
  await exit(running);
});

type Said = { value: unknown } | { problem: string };
const ask = (page: Page, name: unknown, args?: unknown): Promise<Said> => page.evaluate(async ([one, given]) => {
  const { newharnessDesktop: app } = globalThis as unknown as { newharnessDesktop: { call(name: unknown, args: unknown): Promise<unknown> } };
  try { return { value: await app.call(one, given) }; } catch (error) { return { problem: String((error as Error).message) }; }
}, [name, args] as const);

async function openHostile(env: Record<string, string> = { NH_NOTICES: "yes" }) {
  const server = await hostileServer(), address = `http://localhost:${server.port}`;
  const running = await launch(address, { folder: folderWith(address), env });
  const main = await mainPage(running);
  await expect.poll(async () => (await keysOf(running)).held).toEqual([accelerator]);
  await pressKeys(running);
  const quick = await quickPage(running);
  await expect(quick.getByText("hostile page")).toBeVisible();
  return { server, running, main, quick, address, stop: async () => { await exit(running); server.stop(); } };
}
const hide = async (running: ElectronApplication) => { await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes("view=quick"))?.hide(); }); };

test("a hostile page in the small window reaches nobody, and is held as the main one is", async () => {
  const { server, running, quick, stop, address } = await openHostile();
  const preferences = await running.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows().map((each) => ({ preferences: (each.webContents as unknown as { getLastWebPreferences(): object }).getLastWebPreferences(), isShared: each.webContents.session === session.fromPartition("persist:server"), webrtc: each.webContents.getWebRTCIPHandlingPolicy() })));
  expect(preferences).toHaveLength(2);
  expect(preferences[0]).toEqual(preferences[1]);
  expect(preferences[0]).toMatchObject({ isShared: true, webrtc: "disable_non_proxied_udp", preferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  server.reached.length = 0;
  await quick.evaluate(([targets, udp]) => (globalThis as unknown as { go(targets: unknown, udp: unknown): void }).go(targets, udp), [server.targets, server.udp] as const);
  await quick.waitForTimeout(12_000);
  const out = await quick.evaluate(() => (globalThis as unknown as { out: Record<string, string> }).out);
  console.log("HOSTILE QUICK", process.platform, JSON.stringify(out), JSON.stringify([...new Set(server.reached)]));
  expect(server.reached).toEqual([]);
  expect(out.node).toBe("undefined,undefined,undefined,undefined,undefined");
  expect(out.notification).toBe("denied");
  for (const name of ["camera", "screen", "place", "clipboard read", "midi", "bluetooth", "file fetch", "devtools"]) expect(out[name] ?? "refused: no answer", name).toMatch(/^refused/);
  // Its empty page is not left standing, and what comes back is the small page.
  await running.evaluate(({ BrowserWindow }) => { void BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes("view=quick"))?.webContents.executeJavaScript("leaveBy.blank(''); 0"); });
  await quick.waitForTimeout(3000);
  expect(quick.url()).toBe(`${address}/?view=quick`);
  await stop();
});

test("what the page in the small window can ask for", async () => {
  const { running, quick, main, stop } = await openHostile();
  const before = (await windows(running)).length;
  for (const name of ["state", "chooseFolder", "openFolders", "connect", "reveal", "take"]) for (const args of [undefined, "nothing", "nhj1.abc", { workspaceId: "a", path: "b" }]) expect(await ask(quick, name, args), name).toEqual({ problem: "refused" });
  for (const name of ["key", "keys", "showKey", "chooseKey", "saveKeys", "settings", "hide", "show", "answer", "read"]) for (const page of [quick, main]) expect(await ask(page, name, chosen), name).toEqual({ problem: "refused" });
  // The main page has no use for it.
  expect(await ask(main, "openConversation", "abc")).toEqual({ problem: "refused" });
  for (const wrong of [undefined, null, "", "../x", "a/b", "a b", "#/settings", "https://example.org", "x".repeat(65), 1, ["abc"], { id: "abc" }, "abc\n"]) {
    const said = await ask(quick, "openConversation", wrong);
    expect(["refused", "too-often"], JSON.stringify(wrong)).toContain((said as { problem: string }).problem);
  }
  expect((await windows(running)).length).toBe(before);
  expect((await quickLook(running))?.isVisible).toBe(true);
  // Nothing of the keys is in sight.
  expect(await quick.evaluate(() => JSON.stringify(Object.keys((globalThis as unknown as { newharnessDesktop: object }).newharnessDesktop)))).toBe('["version","platform","has","call","on"]');
  await stop();
});

test("openConversation: from a hidden window, from a frame, and too often", async () => {
  const { running, quick, main, stop } = await openHostile();
  await main.evaluate(() => { const world = globalThis as unknown as { told: unknown[]; newharnessDesktop: { on(name: string, handler: (value: unknown) => void): () => void } }; world.told = []; world.newharnessDesktop.on("open", (value) => world.told.push(value)); });
  const told = () => main.evaluate(() => (globalThis as unknown as { told: unknown[] }).told);
  await hide(running);
  for (let i = 0; i < 4; i++) expect(await ask(quick, "openConversation", "abc")).toEqual({ problem: "refused" });
  // A hidden page tries to come to the front, to ask and to stay.
  await quick.evaluate(() => { const world = globalThis as unknown as { window: { focus(): void; open(to: string): void; moveTo(x: number, y: number): void; resizeTo(x: number, y: number): void }; alert(text: string): void; document: { documentElement: { requestFullscreen(): Promise<void> } }; addEventListener(name: string, handler: (event: { preventDefault(): void }) => void): void }; for (let i = 0; i < 20; i++) { world.window.focus(); world.window.open("https://example.org/hidden"); world.alert("x"); world.window.moveTo(0, 0); world.window.resizeTo(1500, 900); void world.document.documentElement.requestFullscreen().catch(() => undefined); } });
  await quick.waitForTimeout(1500);
  expect((await quickLook(running))?.isVisible).toBe(false);
  expect((await windows(running)).filter(({ url }) => url.startsWith("newharness-window"))).toEqual([]);
  expect(await told()).toEqual([]);
  // Hidden for the person, however the page fights the key.
  await pressKeys(running);
  await quick.evaluate(() => { const world = globalThis as unknown as { addEventListener(name: string, handler: (event: { preventDefault(): void; stopImmediatePropagation(): void }) => void, capture?: boolean): void }; for (const name of ["keydown", "keyup", "keypress"]) world.addEventListener(name, (event) => { event.preventDefault(); event.stopImmediatePropagation(); }, true); world.addEventListener("beforeunload", (event) => { event.preventDefault(); }); });
  await escape(running, quick);
  await pressKeys(running);
  await quickPage(running);
  expect(await ask(quick, "openConversation", "conversation-1")).toEqual({ value: true });
  expect(await told()).toEqual([{ conversationId: "conversation-1" }]);
  expect((await quickLook(running))?.isVisible).toBe(false);
  await pressKeys(running);
  await quickPage(running);
  // Frames get nothing of the app, as the script that offers it runs only in the page itself.
  await quick.evaluate(() => { const { document } = globalThis as unknown as { document: { createElement(name: string): Record<string, unknown>; body: { append(each: unknown): void } } }; for (const [name, src] of [["same", "/empty"], ["blank", "about:blank"]]) { const frame = document.createElement("iframe"); frame.name = name; frame.src = src; document.body.append(frame); } });
  await quick.waitForTimeout(1000);
  for (const name of ["same", "blank"]) expect(await quick.frame({ name })?.evaluate(() => typeof (globalThis as unknown as { newharnessDesktop?: unknown }).newharnessDesktop), name).toBe("undefined");
  let last: Said = { value: true };
  for (let i = 0; i < 12; i++) last = await ask(quick, "openConversation", "abc");
  expect(last).toEqual({ problem: "too-often" });
  // It has a text that it does not want to leave, and the app ends all the same.
  await quick.mouse.click(5, 5).catch(() => undefined);
  const ended = running.waitForEvent("close"), begun = Date.now();
  await running.evaluate(({ app }) => { setImmediate(() => app.quit()); });
  await ended;
  console.log("ENDED WITH A PAGE THAT STAYS", process.platform, Date.now() - begun, "ms");
  await stop();
});

test("two windows ask no more than one", async () => {
  const { running, quick, main, stop } = await openHostile();
  const notify = { title: "T", body: "B" };
  const heard: Said[] = [];
  for (let i = 0; i < 8; i++) heard.push(await ask(main, "notify", notify), await ask(quick, "notify", notify));
  expect(heard.filter((each) => "value" in each)).toHaveLength(10);
  expect(heard.slice(10)).toEqual(heard.slice(10).map(() => ({ problem: "too-often" })));
  expect((await seenBy(running)).notices).toHaveLength(10);
  const outside = (page: Page, to: string) => page.evaluate((address) => { for (let i = 0; i < 20; i++) (globalThis as unknown as { open(to: string): void }).open(address); }, to);
  await Promise.all([outside(quick, "https://example.org/quick"), outside(main, "https://example.org/main")]);
  const question = await ownPage(running, "question");
  await question.waitForTimeout(1500);
  const all = (await windows(running)).filter(({ url }) => url.startsWith("newharness-window"));
  console.log("QUESTIONS", process.platform, JSON.stringify(all), await question.locator("#subject").innerText());
  expect(all).toHaveLength(1);
  // The key brings the small window up, and the question stays above it.
  await pressKeys(running);
  await question.waitForTimeout(500);
  if (isLinux) execFileSync("import", ["-window", "root", "test-results/desktop/question-above.png"]);
  expect((await windows(running)).filter(({ isOnTop }) => isOnTop).map(({ url }) => url)).toEqual(["newharness-window://own/question.html"]);
  expect((await seenBy(running)).opened).toEqual([]);
  await stop();
  expect(asked).toEqual([]);
});

test("another address of the server: the app starts again although the small window holds a page", async () => {
  const { running, stop } = await openHostile();
  await hide(running);
  const next = await hostileServer();
  await menu(running, "Address of your server…");
  const page = await ownPage(running, "address");
  await page.locator("#address").fill(`http://localhost:${next.port}`);
  const ended = running.waitForEvent("close");
  await page.getByRole("button", { name: "Continue" }).click({ noWaitAfter: true }).catch(() => undefined);
  await ended;
  next.stop();
  await stop();
});

test("what was opened with the app is for the page in the main window alone", async () => {
  const { running, quick, main, stop } = await openHostile();
  for (const page of [quick, main]) await page.evaluate(() => { const world = globalThis as unknown as { heard: string[]; newharnessDesktop: { on(name: string, handler: () => void): () => void } }; world.heard = []; for (const name of ["compose", "open", "state"]) world.newharnessDesktop.on(name, () => world.heard.push(name)); });
  const heard = (page: Page) => page.evaluate(() => (globalThis as unknown as { heard: string[] }).heard);
  const folder = mkdtempSync(join(tmpdir(), "nh-opened-")), file = join(folder, "secret.txt");
  writeFileSync(file, "the words of the file");
  // One time the small window has the keyboard, one time it is hidden.
  for (const isHidden of [false, true]) {
    if (isHidden) await hide(running); else await pressKeys(running);
    expect(await startAgain(running, [file])).toBe(0);
    await expect.poll(async () => (await heard(main)).filter((each) => each === "compose").length).toBeGreaterThan(isHidden ? 1 : 0);
    for (let i = 0; i < 20; i++) for (const args of [undefined, "nothing", null, {}]) expect(await ask(quick, "take", args)).toEqual({ problem: "refused" });
    expect(await ask(quick, "state")).toEqual({ problem: "refused" });
    expect(await heard(quick)).toEqual([]);
    // It is all still there, and the tries of the other page did not use up what this one may ask.
    const text = await main.evaluate(async () => { const got = (await (globalThis as unknown as { newharnessDesktop: { call(name: string): Promise<{ value?: { name: string; bytes: Uint8Array } }> } }).newharnessDesktop.call("take")) as unknown as { name: string; bytes: Uint8Array }; return [got.name, new TextDecoder().decode(got.bytes)]; });
    expect(text).toEqual(["secret.txt", "the words of the file"]);
    // The main window came to the front, and the small one did not come up.
    await expect.poll(async () => (await windows(running)).find(({ url }) => !isQuick(url))?.isFocused).toBe(true);
    expect((await quickLook(running))?.isVisible).toBe(!isHidden);
  }
  await stop();
});

test("the real pages: links and files go to the main window, whichever one is used", async () => {
  const model = new FakeModel(() => ({ text: "Hello from the model." }));
  const server = await startTestServer({ model }), address = `http://localhost:${server.port}`;
  const running = await launch(address, { folder: folderWith(address) });
  const main = await mainPage(running);
  await signUp(running, main, server.setupCode());
  await pressKeys(running);
  const page = await quickPage(running), box = page.getByRole("textbox", { name: "Message" }), mainBox = main.getByRole("textbox", { name: "Message" });
  await box.fill("mine");
  expect(await startAgain(running, ["newharness://new?text=words%20of%20a%20link"])).toBe(0);
  await expect(mainBox).toHaveValue("words of a link");
  await expect(main.getByText("This text came from a link. Read it first.")).toBeVisible();
  await expect(box).toHaveValue("mine");
  await expect(page.getByText("This text came from a link", { exact: false })).toHaveCount(0);
  await expect.poll(async () => (await windows(running)).find(({ url }) => !isQuick(url))?.isFocused).toBe(true);
  // The drafts are of each page alone, so Enter in the small one sends only what was written there.
  await pressKeys(running);
  await box.press("Enter");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect(mainBox).toHaveValue("words of a link");
  expect(JSON.stringify(model.requests)).not.toContain("words of a link");

  // Signed out: the small page signs in first, and what waits is not taken there.
  await main.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/settings"; });
  await main.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(main.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await main.waitForTimeout(500);
  expect(await startAgain(running, ["newharness://new?text=it%20waits"])).toBe(0);
  await expect(main.getByText("Sign in to go on with what you opened.")).toBeVisible();
  await expect(page.getByText("Sign in to go on with what you opened.")).toHaveCount(0);
  for (const [who, field] of [[page, box], [main, null]] as const) {
    if (who === page) await pressKeys(running);
    await who.getByLabel(/^username/i).fill("ada");
    await who.locator("input[type=password]").fill("correct horse battery");
    await who.getByRole("button", { name: "Sign in", exact: true }).click();
    if (field) { await expect(field).toBeVisible(); await who.waitForTimeout(1500); await expect(field).toHaveValue(""); }
  }
  await main.evaluate(() => { (globalThis as unknown as { location: { hash: string } }).location.hash = "#/new"; });
  await expect(mainBox).toHaveValue("it waits");
  await expect(box).toHaveValue("");
  await exit(running);
  await server.stop();
});
