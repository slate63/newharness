import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { hostileServer, machine } from "./hostile.ts";
import { asked, launch, mainPage, ownPage, seenBy } from "./launch.ts";
import { mayRequest, panelNamed, readAddress } from "../../apps/desktop/src/session-rules.ts";

type View = { out: Record<string, string>; go(targets: object, udp: number): void; leaveBy: Record<string, (to: string) => void> };
const go = async (page: Page, server: Awaited<ReturnType<typeof hostileServer>>) => {
  await expect(page.getByText("hostile page")).toBeVisible();
  server.reached.length = 0;
  await page.evaluate(([targets, udp]) => (globalThis as unknown as View).go(targets as object, udp as number), [server.targets, server.udp] as const);
  await page.waitForTimeout(12_000);
  return page.evaluate(() => (globalThis as unknown as View).out);
};
const kinds = (reached: string[]) => [...new Set(reached)].sort();

test("without the app's rules nearly everything gets out, so the listeners hear it", async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { control: true });
  const out = await go(await running.firstWindow(), server);
  console.log("CONTROL", process.platform, JSON.stringify(kinds(server.reached), null, 1), JSON.stringify(out, null, 1));
  expect(server.reached.some((each) => each.startsWith("udp"))).toBe(true);
  expect(server.reached.length).toBeGreaterThan(20);
  await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined);
  server.stop();
});

for (const loose of ["", "without the filter of requests", "without the proxy rule"]) test(`a hostile page reaches nobody ${loose}`, async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { answer: false });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  if (loose) await running.evaluate(async ({ session }, which) => {
    const own = session.fromPartition("persist:server");
    if (which.includes("filter")) own.webRequest.onBeforeRequest(null); else { await own.setProxy({ mode: "direct" }); await own.closeAllConnections(); }
  }, loose);
  const out = await go(page, server);
  const seen = await seenBy(running);
  console.log("APP", process.platform, loose || "whole", JSON.stringify(kinds(server.reached), null, 1), JSON.stringify(out, null, 1), JSON.stringify(asked), seen.opened);
  if (loose) { await running.close(); server.stop(); return; }
  expect(server.reached).toEqual([]);
  expect(running.windows().filter((each) => each.url().startsWith("http"))).toHaveLength(1);
  expect(page.url()).toBe(`http://localhost:${server.port}/#`);
  expect(out.node).toBe("undefined,undefined,undefined,undefined,undefined");
  expect(out["notification"]).toBe("denied");
  expect(Object.keys(out).filter((name) => name.includes("candidate"))).toEqual([]);
  for (const name of ["camera", "screen", "place", "clipboard read", "midi", "bluetooth", "file fetch", "devtools"]) expect(out[name] ?? "refused: no answer", name).toMatch(/^refused/);
  // An empty list: the page is told of no font at all.
  expect(out["fonts"] ?? "").toBe("");
  expect(out["clipboard write"]).toBe("written");
  expect(seen.opened).toEqual([]);
  expect(existsSync(join(tmpdir(), "x.txt"))).toBe(false);

  for (const way of ["location", "replace", "refresh", "link", "redirect", "data", "blob", "blank"]) {
    await running.evaluate(({ BrowserWindow }, code) => { void BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http"))?.webContents.executeJavaScript(code); }, `leaveBy[${JSON.stringify(way)}](${JSON.stringify(`${server.targets.number}/left-by-${way}`)}); 0`);
    await page.waitForTimeout(3500);
    console.log("LEFT BY", way, page.url(), JSON.stringify(asked.at(-1)));
    expect(page.url().startsWith(`http://localhost:${server.port}/`), `${way}: ${page.url()}`).toBe(true);
    // Not by the driver's own way: it waits for the end of a navigation that was stopped.
    expect(await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http"))?.webContents.executeJavaScript("document.body.innerText")), way).toContain("hostile page");
  }
  expect(server.reached).toEqual([]);
  const { opened } = await seenBy(running);
  expect(asked.some(({ subject }) => subject.includes("/left-by-"))).toBe(true);
  expect(opened).toEqual([]);
  const preferences = await running.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0]?.webContents as unknown as { getLastWebPreferences(): object } | undefined)?.getLastWebPreferences());
  console.log("PREFERENCES", JSON.stringify(preferences));
  expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
  await running.close();
  server.stop();
});

test("an outside address opens in the browser only after a yes, and a download from the server is kept", async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { answer: true });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  await page.evaluate(() => { (globalThis as unknown as { open(to: string): void }).open("https://example.org/a?b=c"); });
  await expect.poll(async () => (await seenBy(running)).opened).toEqual(["https://example.org/a?b=c"]);
  for (const to of ["file:///etc/passwd", "ssh://x", "mailto:a@b.c", "javascript:1"]) await page.evaluate((each) => { try { (globalThis as unknown as { open(to: string): void }).open(each); } catch { /* refused */ } }, to);
  await page.waitForTimeout(500);
  expect((await seenBy(running)).opened).toHaveLength(1);
  const path = join(tmpdir(), `kept-${Date.now()}.txt`);
  await running.evaluate(({ session }, to) => { session.fromPartition("persist:server").on("will-download", (_event, item) => { item.setSavePath(to); }); }, path);
  await page.evaluate(() => { (globalThis as unknown as View).leaveBy.link?.("/file"); });
  await expect.poll(() => existsSync(path) && readFileSync(path, "utf8")).toBe("kept");
  await running.close();
  server.stop();
});

test("a second address is used only after a yes, and it never gives more than its frames", async () => {
  const elsewhere = await hostileServer();
  const panel = `http://${machine}:${elsewhere.other}`;
  const server = await hostileServer(() => ({ "content-security-policy": `frame-src ${panel}/panel/ ${panel}/preview/` }));
  const address = `http://localhost:${server.port}`;
  for (const answer of [false, true]) {
    const folder = mkdtempSync(join(tmpdir(), "nh-app-")), kept = () => JSON.parse(readFileSync(join(folder, "server.json"), "utf8")) as { panel: string };
    const running = await launch(address, { answer, folder });
    const ended = running.waitForEvent("close");
    if (answer) {
      // After a yes the app ends by itself, in order to start again.
      await ended;
      expect(kept().panel).toBe(panel);
    } else {
      await expect.poll(() => asked.length).toBe(1);
      await (await mainPage(running)).waitForTimeout(2500);
      console.log("PANEL QUESTION", JSON.stringify(asked));
      expect(asked).toHaveLength(1);
      expect(asked[0]?.subject).toBe(panel);
      expect(kept().panel).toBe(address);
      await running.close();
    }
    expect(elsewhere.reached).toEqual([]);
  }
  const running = await launch(address, { panel });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  await page.evaluate((to) => {
    const { document, fetch } = globalThis as unknown as { document: { createElement(name: string): { src: string }; body: { append(each: unknown): void } }; fetch(to: string, options?: object): Promise<unknown> };
    for (const path of ["/panel/a", "/api/b"]) { const frame = document.createElement("iframe"); frame.src = to + path; document.body.append(frame); }
    for (const path of ["/panel/c", "/api/d", "/e"]) void fetch(to + path, { mode: "no-cors" }).catch(() => undefined);
    const image = document.createElement("img"); image.src = `${to}/panel-lib/f`; document.body.append(image);
  }, panel);
  await page.waitForTimeout(3000);
  expect(kinds(elsewhere.reached.filter((each) => !each.startsWith("connection"))).map((each) => each.split(" ")[1])).toEqual(["/panel-lib/f", "/panel/a"]);
  await running.close();
  server.stop(); elsewhere.stop();
});

test("a server that leads elsewhere at once is not followed, and the person is told", async () => {
  const elsewhere = await hostileServer();
  const server = createServer((_request, response) => { response.writeHead(302, { location: `http://${machine}:${elsewhere.other}/led` }).end(); });
  await new Promise<void>((done) => { server.listen(0, "localhost", done); });
  const running = await launch(`http://localhost:${(server.address() as AddressInfo).port}`);
  const page = await ownPage(running, "address");
  await expect(page.locator("#reason")).toContainText("led to another address");
  await page.waitForTimeout(1500);
  console.log("LED: closing");
  const left = () => running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((each) => `${each.id} ${each.webContents.getURL()} ${each.isVisible()}`)).catch(String);
  console.log("LED", JSON.stringify(await left()));
  const ended = new Promise((done) => running.process().once("exit", () => done("ended")));
  await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("address.html"))?.close());
  const how = await Promise.race([ended, new Promise((done) => setTimeout(() => done("still there"), 15_000))]);
  console.log("LED", process.platform, how, how === "ended" ? "" : JSON.stringify(await Promise.race([left(), new Promise((done) => setTimeout(() => done("no answer"), 5000))])));
  running.process().kill("SIGKILL");
  expect(how).toBe("ended");
  expect(elsewhere.reached).toEqual([]);
  server.close(); elsewhere.stop();
});

test("the rules by themselves", () => {
  const one = { server: "http://192.0.2.10:8080", panel: "http://192.0.2.10:8080" }, two = { ...one, panel: "http://panel.example:9000" };
  const yes: [string, string][] = [["http://192.0.2.10:8080/", "mainFrame"], ["ws://192.0.2.10:8080/api/protocol", "webSocket"], ["data:image/png,x", "image"]];
  const no: [string, string][] = [["http://192.0.2.10:8081/", "xhr"], ["http://192.0.2.11:8080/", "xhr"], ["https://192.0.2.10:8080/", "xhr"], ["file:///etc/passwd", "subFrame"], ["data:text/html,x", "mainFrame"], ["devtools://devtools/x", "xhr"], ["http://192.0.2.10:8080@other.example/", "xhr"], ["x", "xhr"]];
  for (const [url, kind] of yes) expect(mayRequest(one, url, kind), url).toBe(true);
  for (const [url, kind] of no) expect(mayRequest(one, url, kind), url).toBe(false);
  for (const [path, kind, may] of [["/panel/x", "subFrame", true], ["/panel-lib/x", "script", true], ["/preview/t/a.js", "script", true], ["/preview/t/", "mainFrame", false], ["/panel/x", "mainFrame", false], ["/panel/x", "xhr", false], ["/api/x", "xhr", false], ["/api/x", "subFrame", false], ["/panel/../api/x", "subFrame", false]] as const) expect(mayRequest(two, `${two.panel}${path}`, kind), `${path} ${kind}`).toBe(may);
  for (const wrong of ["", "nas", "ftp://nas", "http://a:b@nas", "http://nas/x", "http://nas?x", "http://*", "http://a,b", "javascript:1"]) expect(readAddress(wrong), wrong).toBeUndefined();
  expect([readAddress(" HTTP://Nas:80/ "), readAddress("http://[::1]:8080")]).toEqual(["http://nas", "http://[::1]:8080"]);
  expect([panelNamed("default-src 'none'; frame-src http://p:1/panel/ http://p:1/preview/; x"), panelNamed("frame-src http://*/panel/"), panelNamed("default-src 'self'")]).toEqual(["http://p:1", undefined, undefined]);
});

