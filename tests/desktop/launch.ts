import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test as base } from "@playwright/test";

const root = join(import.meta.dirname, "../..");
const executablePath = createRequire(join(root, "apps/desktop/package.json"))("electron") as string;

export async function launch(address: string, options: { panel?: string; control?: boolean; answer?: number; folder?: string; failed?: number; args?: string[] } = {}): Promise<ElectronApplication> {
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "nh-app-"));
  if (options.panel) writeFileSync(join(folder, "server.json"), JSON.stringify({ address, panel: options.panel }));
  const running = await _electron.launch({
    executablePath, chromiumSandbox: true, env: { ...process.env as Record<string, string>, NH_ANSWER: String(options.answer ?? 1), NH_FAILED: String(options.failed ?? 0) },
    args: ["-r", join(import.meta.dirname, "stub.cjs"), ...(options.args ?? []), ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folder}`, `--server=${address}`, options.control ? join(import.meta.dirname, "control") : join(root, "apps/desktop")],
  });
  if (process.env.NH_SHOW) running.process().stderr?.on("data", (chunk: Buffer) => { process.stderr.write(chunk); });
  return running;
}
/** Without a driver, for a start that ends by itself. Gives how it ended. */
export function runToItsEnd(address: string, folder: string, answers: Record<string, string>): Promise<number | null> {
  const child = spawn(executablePath, ["-r", join(import.meta.dirname, "stub.cjs"), ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folder}`, `--server=${address}`, join(root, "apps/desktop")], { env: { ...process.env, ...answers }, stdio: "ignore" });
  return new Promise((done, fail) => {
    const late = setTimeout(() => { child.kill("SIGKILL"); fail(new Error("The app did not end by itself.")); }, 30_000);
    child.once("exit", (code) => { clearTimeout(late); done(code); });
  });
}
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
export type Seen = { questions: { message: string; detail: string }[]; opened: string[]; relaunched: number };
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
