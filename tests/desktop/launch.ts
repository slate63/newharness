import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, type ElectronApplication, test as base } from "@playwright/test";

const root = join(import.meta.dirname, "../..");
const executablePath = createRequire(join(root, "apps/desktop/package.json"))("electron") as string;

export async function launch(address: string, options: { panel?: string; control?: boolean; answer?: number; folder?: string; args?: string[] } = {}): Promise<ElectronApplication> {
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), "nh-app-"));
  if (options.panel) writeFileSync(join(folder, "server.json"), JSON.stringify({ address, panel: options.panel }));
  const running = await _electron.launch({
    executablePath, chromiumSandbox: true, env: { ...process.env as Record<string, string>, NH_ANSWER: String(options.answer ?? 1) },
    args: ["-r", join(import.meta.dirname, "stub.cjs"), ...(options.args ?? []), ...(process.platform === "linux" ? ["--password-store=basic"] : ["--use-mock-keychain"]), `--user-data-dir=${folder}`, `--server=${address}`, options.control ? join(import.meta.dirname, "control") : join(root, "apps/desktop")],
  });
  if (process.env.NH_SHOW) running.process().stderr?.on("data", (chunk: Buffer) => { process.stderr.write(chunk); });
  return running;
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
export { expect } from "@playwright/test";
export type { Page, Response } from "@playwright/test";
