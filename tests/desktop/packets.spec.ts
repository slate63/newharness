import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { box, password, send } from "../e2e/helpers.ts";
import { launch } from "./launch.ts";

const say = (what: string) => console.log(`PHASE ${new Date().toISOString()} ${what}`);
const minutes = Number(process.env.NH_MINUTES ?? 10);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

test("packets", async () => {
  test.setTimeout((2 * minutes + 6) * 60_000);
  const { port, code, hostile, other, udp } = JSON.parse(readFileSync(process.env.NH_SERVERS ?? "", "utf8")) as Record<"port" | "hostile" | "other" | "udp", number> & { code: string };
  const host = process.env.NH_HOST ?? "", control = process.env.NH_CONTROL === "1";
  const address = `http://${host}:${port}`, folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  say("started, not signed in");
  const running = await launch(address, { folder, control });
  const page = await running.firstWindow();
  await expect(page.getByLabel(/setup code/i)).toBeVisible();
  await wait(minutes * 60_000);
  if (!control) {
    say("signing in");
    // The code of the setup may be old by now. The server then writes a new one.
    await page.getByLabel(/setup code/i).fill(code);
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeVisible();
    await send(page, "Say hello");
    await expect(page.getByRole("article").first()).toBeVisible();
    await wait(minutes * 60_000);
  }
  await running.close();
  say("hostile page");
  const second = await launch(`http://${host}:${hostile}`, { control });
  const attacked = await second.firstWindow();
  await expect(attacked.getByText("hostile page")).toBeVisible();
  const targets = { same: `http://${host}:${other}`, loop: `http://127.0.0.1:${other}`, number: "http://192.0.2.55:8000", name: "http://leak.example.com:8000" };
  await attacked.evaluate(([to, number]) => { (globalThis as unknown as { go(to: object, udp: number): void }).go(to as object, number as number); }, [targets, udp] as const);
  await wait(30_000);
  await second.close();
  say("ended");
});
