// TEMPORARY: can a hostile page make the app stand still? The app as it ships and the one without its proxy rule take turns, and each step says when it begins and ends.
import { spawnSync } from "node:child_process";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, seenBy } from "./launch.ts";

type View = { out: Record<string, string>; go(targets: object, udp: number): void };
const late = Symbol("late");
const within = <T>(work: Promise<T>, ms: number): Promise<T | typeof late> => Promise.race([work, new Promise<typeof late>((done) => { setTimeout(() => done(late), ms); })]);
const answers = async (work: Promise<unknown> | undefined) => { const begun = Date.now(), said = work && await within(work.then((value) => `yes ${JSON.stringify(value)}`, (error: unknown) => `failed: ${String(error).slice(0, 200)}`), 5000); return `${said === late ? "NO" : said} (${Date.now() - begun} ms)`; };

for (let time = 1; time <= 20; time++) for (const kind of ["whole", "loose"] as const) test(`${kind}, time ${time}`, async () => {
  const server = await hostileServer();
  let running: ElectronApplication | undefined, page: Page | undefined;
  const step = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const begun = Date.now();
    console.log("STEP", kind, time, name, "begins");
    const doing = work();
    doing.catch(() => undefined);
    const said = await within(doing, 30_000);
    if (said !== late) { console.log("STEP", kind, time, name, "ended after", Date.now() - begun, "ms"); return said; }
    console.log("HUNG", process.platform, kind, time, name);
    const child = running?.process();
    console.log("HUNG main process answers:", await answers(running?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((each) => [each.webContents.getURL(), each.webContents.isLoading(), each.webContents.isCrashed(), each.isVisible()]))));
    console.log("HUNG page answers:", await answers(page?.evaluate(() => 1)));
    const list = spawnSync("sh", ["-c", "ps -axo pid,ppid,stat,%cpu,etime,command | grep -i [e]lectron | cut -c1-240"], { encoding: "utf8" }).stdout;
    console.log("HUNG processes\n" + list);
    const pids = child?.pid ? [child.pid] : list.split("\n").filter((line) => line.includes("stub.cjs")).map((line) => Number(line.trim().split(/\s+/)[0])).filter(Boolean);
    for (const pid of pids.slice(0, 2)) if (process.platform === "darwin") console.log("HUNG sample", pid, "\n" + spawnSync("sample", [String(pid), "5", "-mayDie"], { encoding: "utf8", timeout: 40_000 }).stdout.slice(0, 40_000));
    for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* it has ended */ }
    throw new Error(`${name} took longer than 30 s`);
  };
  try {
    running = await step("launch", () => launch(`http://localhost:${server.port}`, { answer: false }));
    const app = running;
    page = await step("mainPage", () => mainPage(app));
    const shown = page;
    await step("first look", () => expect(shown.getByText("hostile page")).toBeVisible());
    if (kind === "loose") {
      await step("setProxy", () => app.evaluate(({ session }) => session.fromPartition("persist:server").setProxy({ mode: "direct" })));
      await step("closeAllConnections", () => app.evaluate(({ session }) => session.fromPartition("persist:server").closeAllConnections()));
    }
    server.reached.length = 0;
    await step("go", () => shown.evaluate(([targets, udp]) => (globalThis as unknown as View).go(targets as object, udp as number), [server.targets, server.udp] as const));
    // Asked every second, so that a short standstill is seen too.
    let slowest = 0;
    await step("twelve seconds", async () => { for (const end = Date.now() + 12_000; Date.now() < end;) { const begun = Date.now(); await app.evaluate(() => 1); slowest = Math.max(slowest, Date.now() - begun); await new Promise((done) => { setTimeout(done, 1000); }); } });
    await step("read", () => shown.evaluate(() => Object.keys((globalThis as unknown as View).out).length));
    await step("seenBy", () => seenBy(app));
    await step("close", () => app.close());
    console.log("RAN", process.platform, kind, time, "slowest answer of the main process", slowest, "ms, reached", server.reached.length);
    if (kind === "whole") expect(server.reached).toEqual([]);
  } finally { server.stop(); }
});
