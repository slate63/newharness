import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { send } from "../e2e/helpers.ts";
import { launch, signUp } from "./launch.ts";

const say = (what: string) => console.log(`PHASE ${new Date().toISOString()} ${what}`);
const minutes = Number(process.env.NH_MINUTES ?? 10);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("packets", async () => {
  test.setTimeout((2 * minutes + 6) * 60_000);
  const read = () => JSON.parse(readFileSync(process.env.NH_SERVERS ?? "", "utf8")) as Record<"port" | "hostile" | "other" | "udp", number> & { code: string };
  const { port, hostile, other, udp } = read();
  const host = process.env.NH_HOST ?? "", control = process.env.NH_CONTROL === "1";
  const address = `http://${host}:${port}`, folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  say("started, not signed in");
  const running = await launch(address, { folder, control });
  const page = await running.firstWindow();
  await expect(page.getByLabel(/setup code/i)).toBeVisible();
  await wait(minutes * 60_000);
  if (!control) {
    say("signing in");
    // The first code is too old by now. The page asks for a new one.
    await page.reload();
    await wait(4000);
    const { code } = read();
    await signUp(running, page, code);
    await send(page, "Say hello");
    await expect(page.getByRole("article").first()).toBeVisible();
    await wait(minutes * 60_000);
  }
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  say("hostile page");
  const second = await launch(`http://${host}:${hostile}`, { control });
  const attacked = await second.firstWindow();
  await expect(attacked.getByText("hostile page")).toBeVisible();
  const targets = { same: `http://${host}:${other}`, loop: `http://127.0.0.1:${other}`, number: "http://192.0.2.55:8000", name: "http://leak.example.com:8000" };
  await attacked.evaluate(([to, number]) => { (globalThis as unknown as { go(to: object, udp: number): void }).go(to as object, number as number); }, [targets, udp] as const);
  await wait(30_000);
  await second.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  say("ended");
});
