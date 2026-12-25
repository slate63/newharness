import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test as base } from "@playwright/test";

const root = join(import.meta.dirname, "../..");
const executablePath = createRequire(join(root, "apps/desktop/package.json"))("electron") as string;

const folders = new Map<ElectronApplication, string>();
/** What was handed to another program of the computer, without the app being asked. Only Linux tells it. */
export const handedOver = (running: ElectronApplication): string => { try { return readFileSync(join(folders.get(running) ?? "", "opened-by-system.txt"), "utf8"); } catch { return ""; } };
const own = "newharness-window://own/";
export type Asked = { title: string; subject: string; note: string };
export const asked: Asked[] = [];
/** Answers each question of the app as a person would, and notes it. */
function answering(running: ElectronApplication, allow: boolean): void {
  const answer = async (page: Page): Promise<void> => {
    if (page.url() !== `${own}question.html`) await page.waitForURL(`${own}question.html`, { timeout: 5000 });
    const text = (id: string) => page.locator(id).innerText();
    await expect(page.locator("#title")).not.toBeEmpty();
    asked.push({ title: await text("#title"), subject: await text("#subject"), note: await page.locator("#note").textContent() ?? "" });
    await page.waitForTimeout(700);
    await page.locator(allow ? "#yes" : "#no").click();
  };
  const each = (page: Page) => void answer(page).catch(() => undefined);
  running.on("window", each);
  for (const page of running.windows()) each(page);
}
type Options = { panel?: string; control?: boolean; answer?: boolean; folder?: string; args?: string[]; main?: string; words?: string[]; env?: Record<string, string> };
/** Without an address the app does not know its server yet. */
export async function launch(address: string | undefined, options: Options = {}): Promise<ElectronApplication> {
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "nh-app-"));
  if (address && !options.control) writeFileSync(join(folder, "server.json"), JSON.stringify({ address, panel: options.panel ?? address }));
  const running = await _electron.launch({
    executablePath, chromiumSandbox: true, colorScheme: null, env: { ...process.env as Record<string, string>, PATH: `${join(import.meta.dirname, "bin")}:${process.env.PATH}`, NH_OPENED: join(folder, "opened-by-system.txt"), ...options.env },
    args: ["-r", join(import.meta.dirname, "stub.cjs"), ...(options.args ?? []), ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folder}`, ...(options.control ? [`--server=${address}`] : []), options.main ?? (options.control ? join(import.meta.dirname, "control") : join(root, "apps/desktop")), ...(options.words ?? [])],
  });
  running.process().stderr?.on("data", (chunk: Buffer) => { const text = String(chunk); if (/Error|NOTE/.test(text)) console.log("STDERR", text.slice(0, 600)); });
  folders.set(running, folder);
  asked.length = 0;
  if (options.answer !== undefined) answering(running, options.answer);
  return running;
}
/** Starts the app once more beside one that runs, with these words, as Windows and Linux do for a link and for files. Gives how it ended. */
export function startAgain(running: ElectronApplication, words: string[], before: string[] = []): Promise<number | null> {
  const child = spawn(executablePath, ["-r", join(import.meta.dirname, "stub.cjs"), ...before, ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folders.get(running)}`, join(root, "apps/desktop"), ...words], { env: process.env, stdio: "ignore" });
  return new Promise((done, fail) => {
    const late = setTimeout(() => { child.kill("SIGKILL"); fail(new Error("The second start did not end by itself.")); }, 30_000);
    child.once("exit", (code) => { clearTimeout(late); done(code); });
  });
}
/** Without a driver, for a start that ends by itself. Gives how it ended. */
export function runToItsEnd(address: string, folder: string, more: Record<string, string>): Promise<number | null> {
  writeFileSync(join(folder, "server.json"), JSON.stringify({ address, panel: address }));
  const child = spawn(executablePath, ["-r", join(import.meta.dirname, "stub.cjs"), ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folder}`, join(root, "apps/desktop")], { env: { ...process.env, ...more }, stdio: "ignore" });
  return new Promise((done, fail) => {
    const late = setTimeout(() => { child.kill("SIGKILL"); fail(new Error("The app did not end by itself.")); }, 30_000);
    child.once("exit", (code) => { clearTimeout(late); done(code); });
  });
}
export const mainPage = async (running: ElectronApplication): Promise<Page> => {
  await expect.poll(() => running.windows().some((page) => page.url().startsWith("http"))).toBe(true);
  return running.windows().find((page) => page.url().startsWith("http")) as Page;
};
export const ownPage = async (running: ElectronApplication, name: string): Promise<Page> => {
  await expect.poll(() => running.windows().some((page) => page.url() === `${own}${name}.html`), { timeout: 15_000 }).toBe(true);
  const page = running.windows().filter((each) => !each.isClosed()).findLast((each) => each.url() === `${own}${name}.html`) as Page;
  await expect.poll(() => running.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().some((each) => each.webContents.getURL() === url && each.isVisible()), `${own}${name}.html`)).toBe(true);
  return page;
};
export async function signUp(running: ElectronApplication, page: Page, code: string): Promise<void> {
  // The virtual display has no window manager that would give the window the keyboard.
  await running.evaluate(({ BrowserWindow }) => { const [window] = BrowserWindow.getAllWindows(); window?.focus(); window?.webContents.focus(); });
  await page.getByLabel(/setup code/i).fill(code);
  await page.getByLabel(/^username/i).fill("ada");
  const fields = page.locator("input[type=password]");
  for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill("correct horse battery");
  await page.getByRole("button", { name: "Create the administrator account" }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible({ timeout: 20_000 });
}
/** Presses a button that closes its window, which can be gone before the driver has noticed that it clicked. */
export const press = async (page: Page, button: string): Promise<void> => {
  await page.waitForTimeout(700);
  await page.locator(button).click({ noWaitAfter: true }).catch((error: unknown) => { if (!String(error).includes("has been closed")) throw error; });
  await expect.poll(() => page.isClosed()).toBe(true);
};
/** Closes the app like a person who quits. One that hangs is looked into and then stopped, and fails the test. */
export const quit = async (running: ElectronApplication): Promise<void> => {
  const child = running.process(), { pid } = child, begun = Date.now();
  const closed = await Promise.race([running.close().then(() => true), new Promise<false>((done) => { setTimeout(() => done(false), 25_000); })]);
  console.log("CLOSED", process.platform, closed, Date.now() - begun, "ms");
  if (closed) return;
  const look = spawnSync("sh", ["-c", process.platform === "darwin" ? `ps -axo pid,ppid,stat,command | grep -i electron | cut -c1-200; sample ${pid} 2 -mayDie 2>/dev/null | head -150` : `ps axo pid,ppid,stat,wchan,args | grep -i electron | cut -c1-200`], { encoding: "utf8" });
  console.log("HUNG", look.stdout);
  child.kill("SIGKILL");
  throw new Error("The app did not close.");
};
export type Seen = { opened: string[]; relaunched: number; shown: string[]; openedPaths: string[]; notices: { title: string; body: string }[]; closedNotices: number; windows: { name: string; at: number; closed: number }[] };
export const seenBy = (running: ElectronApplication): Promise<Seen> => running.evaluate(() => (globalThis as unknown as { seen: Seen }).seen);

/** The proofs written for browsers, run in Electron's engine without any rule of the app, so that only the server's headers hold. */
export const test = base.extend<{ running: ElectronApplication }>({
  // oxlint-disable-next-line no-empty-pattern
  running: async ({}, use) => {
    const running = await launch("about:blank", { control: true, args: ["--host-resolver-rules=MAP nas.local localhost"] });
    await use(running);
    await running.close();
  },
  context: async ({ running }, use) => { await use(running.context()); },
  page: async ({ running }, use) => { await use(await running.firstWindow()); },
});
