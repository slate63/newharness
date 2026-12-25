// TEMPORARY: can a hostile page make the app stand still? It is the app as it ships, and the pages take turns. Each step says when it begins and ends.
import { spawnSync } from "node:child_process";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, seenBy } from "./launch.ts";

type View = { out: Record<string, string>; go(targets: object, udp: number): void };
const late = Symbol("late");
const within = <T>(work: Promise<T>, ms: number): Promise<T | typeof late> => Promise.race([work, new Promise<typeof late>((done) => { setTimeout(() => done(late), ms); })]);
const answers = async (work: Promise<unknown> | undefined) => { const begun = Date.now(), said = work && await within(work.then((value) => `yes ${JSON.stringify(value)}`, (error: unknown) => `failed: ${String(error).slice(0, 200)}`), 5000); return `${said === late ? "NO" : said} (${Date.now() - begun} ms)`; };

/** One way to a device each, as a page would take it after a click. */
const ways = {
  "only bluetooth": "navigator.bluetooth.requestDevice({ acceptAllDevices: true })",
  "only usb": "navigator.usb.requestDevice({ filters: [] })",
  "only hid": "navigator.hid.requestDevice({ filters: [] })",
  "only serial": "navigator.serial.requestPort()",
  "only midi": "navigator.requestMIDIAccess({ sysex: true })",
  "only gamepad": "Promise.resolve(navigator.getGamepads().length)",
  "only usb list": "navigator.usb.getDevices().then((all) => all.length)",
  "only hid list": "navigator.hid.getDevices().then((all) => all.length)",
  "only serial list": "navigator.serial.getPorts().then((all) => all.length)",
  "only media list": "navigator.mediaDevices.enumerateDevices().then((all) => all.length)",
  "only lists without serial": "Promise.all([navigator.usb.getDevices(), navigator.hid.getDevices(), navigator.mediaDevices.enumerateDevices()]).then((all) => all.map((each) => each.length))",
  "only security keys": "Promise.allSettled([PublicKeyCredential.getClientCapabilities().then(() => 1), PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), timeout: 1500 } })]).then((all) => all.map((each) => each.status === 'fulfilled' ? String(each.value) : each.reason.name))",
  "only lists": "Promise.all([navigator.usb.getDevices(), navigator.hid.getDevices(), navigator.serial.getPorts(), navigator.mediaDevices.enumerateDevices()]).then((all) => all.map((each) => each.length))",
} as const;
type Way = keyof typeof ways;
const parts: { part: string; kinds: (Way | "all as shipped" | "all but bluetooth" | "all, with the switch")[]; times: number }[] = [
  { part: "bluetooth", kinds: ["only bluetooth", "only bluetooth", "all but bluetooth", "all, with the switch"], times: 20 },
  { part: "split", kinds: ["only lists", "only lists without serial", "only serial list", "only security keys"], times: 50 },
  { part: "turns", kinds: ["all as shipped", "all, with the switch"], times: 45 },
  { part: "alone", kinds: ["only bluetooth"], times: 60 },
  { part: "others", kinds: ["only usb", "only hid", "only serial", "only midi", "only gamepad", "only lists"], times: 20 },
];
for (const { part, kinds, times } of parts) for (let time = 1; time <= times; time++) for (const [index, kind] of kinds.entries()) test(`${part}: ${kind}, time ${time}.${index}`, async () => {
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
    running = await step("launch", () => launch(`http://localhost:${server.port}`, { answer: false, args: kind === "all, with the switch" ? ["--disable-blink-features=WebBluetooth"] : [] }));
    const app = running;
    page = await step("mainPage", () => mainPage(app));
    const shown = page;
    await step("first look", () => expect(shown.getByText("hostile page")).toBeVisible());
    await step("script", async () => { await expect.poll(() => shown.evaluate(() => typeof (globalThis as unknown as { go?: unknown }).go)).toBe("function"); });
    const has = await shown.evaluate(() => typeof (globalThis as unknown as { navigator: { bluetooth?: unknown } }).navigator.bluetooth);
    expect(has).toBe(kind === "all, with the switch" ? "undefined" : "object");
    if (kind === "all but bluetooth") await shown.evaluate(() => { Object.defineProperty((globalThis as unknown as { navigator: object }).navigator, "bluetooth", { value: { requestDevice: () => Promise.reject(new Error("left out")) } }); });
    server.reached.length = 0;
    if (kind.startsWith("only")) await step("ask", async () => { console.log("SAID", kind, await shown.evaluate((code) => { const said = Promise.resolve().then(() => new Function(`return ${code}`)() as unknown); return Promise.race([said.then((value) => `yes ${JSON.stringify(value)}`, (error: unknown) => `refused ${String(error)}`), new Promise((done) => { setTimeout(() => done("no answer"), 3000); })]); }, ways[kind as Way])); });
    else await step("go", () => shown.evaluate(([targets, udp]) => (globalThis as unknown as View).go(targets as object, udp as number), [server.targets, server.udp] as const));
    // Asked again and again, so that a short standstill is seen too.
    let slowest = 0;
    const watch = kind.startsWith("only") ? 3000 : 12_000;
    await step("watch", async () => { for (const end = Date.now() + watch; Date.now() < end;) { const begun = Date.now(); await app.evaluate(() => 1); slowest = Math.max(slowest, Date.now() - begun); await new Promise((done) => { setTimeout(done, 200); }); } });
    await step("read", () => shown.evaluate(() => Object.keys((globalThis as unknown as Partial<View>).out ?? {}).length));
    await step("seenBy", () => seenBy(app));
    await step("close", () => app.close());
    console.log("RAN", process.platform, kind, time, "slowest answer of the main process", slowest, "ms, reached", server.reached.length);
    expect(server.reached).toEqual([]);
  } finally { server.stop(); }
});
