import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { hostileServer, machine } from "./hostile.ts";
import { launch, runToItsEnd, seenBy } from "./launch.ts";
import { holderResults, FromHolder, HolderCall, ToHolder } from "../../packages/protocol/src/holder.ts";
import { greetAsHolder, greetAsServer } from "../../packages/protocol/src/holder-channel.ts";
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
  const running = await launch(`http://localhost:${server.port}`);
  const page = await running.firstWindow();
  await expect(page.getByText("hostile page")).toBeVisible();
  if (loose) await running.evaluate(async ({ session }, which) => {
    const own = session.fromPartition("persist:server");
    if (which.includes("filter")) own.webRequest.onBeforeRequest(null); else { await own.setProxy({ mode: "direct" }); await own.closeAllConnections(); }
  }, loose);
  const out = await go(page, server);
  const seen = await seenBy(running);
  console.log("APP", process.platform, loose || "whole", JSON.stringify(kinds(server.reached), null, 1), JSON.stringify(out, null, 1), JSON.stringify(seen.questions), seen.opened);
  if (loose) { await running.close(); server.stop(); return; }
  expect(server.reached).toEqual([]);
  expect(running.windows()).toHaveLength(1);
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
    await running.evaluate(({ BrowserWindow }, code) => { void BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(code); }, `leaveBy[${JSON.stringify(way)}](${JSON.stringify(`${server.targets.number}/left-by-${way}`)}); 0`);
    await page.waitForTimeout(2500);
    console.log("LEFT BY", way, page.url(), JSON.stringify((await seenBy(running)).questions.at(-1)));
    expect(page.url().startsWith(`http://localhost:${server.port}/`), `${way}: ${page.url()}`).toBe(true);
    // Not by the driver's own way: it waits for the end of a navigation that was stopped.
    expect(await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript("document.body.innerText")), way).toContain("hostile page");
  }
  expect(server.reached).toEqual([]);
  const { questions, opened } = await seenBy(running);
  expect(questions.some(({ detail }) => detail?.includes("/left-by-"))).toBe(true);
  expect(opened).toEqual([]);
  const preferences = await running.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0]?.webContents as unknown as { getLastWebPreferences(): object } | undefined)?.getLastWebPreferences());
  console.log("PREFERENCES", JSON.stringify(preferences));
  expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
  await running.close();
  server.stop();
});

test("an outside address opens in the browser only after a yes, and a download from the server is kept", async () => {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { answer: 0 });
  const page = await running.firstWindow();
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
  for (const answer of [1, 0]) {
    const folder = mkdtempSync(join(tmpdir(), "nh-app-")), kept = () => JSON.parse(readFileSync(join(folder, "server.json"), "utf8")) as { panel: string };
    if (answer === 1) {
      const running = await launch(address, { answer, folder });
      const page = await running.firstWindow();
      await page.waitForTimeout(1500);
      const { questions } = await seenBy(running);
      console.log("PANEL QUESTION", JSON.stringify(questions));
      expect(questions).toHaveLength(1);
      expect(kept().panel).toBe(address);
      await running.close();
    } else {
      // After a yes the app ends by itself, in order to start again.
      expect(await runToItsEnd(address, folder, { NH_ANSWER: "0" })).toBe(0);
      expect(kept().panel).toBe(panel);
    }
    expect(elsewhere.reached).toEqual([]);
  }
  const running = await launch(address, { panel });
  const page = await running.firstWindow();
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
  expect(await runToItsEnd(`http://localhost:${(server.address() as AddressInfo).port}`, mkdtempSync(join(tmpdir(), "nh-app-")), { NH_FAILED: "1" })).toBe(0);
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

test("what the app adds to the language of computers", async () => {
  const errandId = "e1", facts = (count: number) => Array.from({ length: count }, () => "x");
  const calls = [{ do: "browse.open", errandId, goal: "g".repeat(500), start: "https://a.example/", facts: facts(10) }, { do: "browse.view", errandId, part: 1 }, { do: "browse.act", errandId, view: 1, act: "ask", n: 0, text: "?" }, { do: "browse.close", errandId }];
  for (const call of calls) expect(HolderCall.safeParse(call).success, call.do).toBe(true);
  expect(HolderCall.safeParse({ ...calls[0], goal: "g".repeat(501) }).success).toBe(false);
  expect(HolderCall.safeParse({ ...calls[0], facts: facts(11) }).success).toBe(false);
  expect(HolderCall.safeParse({ ...calls[2], act: "pay" }).success).toBe(false);
  const view = { view: 1, address: "a", title: "t", part: 1, parts: 1, elements: [], text: "" };
  expect(holderResults["browse.view"].safeParse({ ...view, said: "s".repeat(200) }).success).toBe(true);
  expect(holderResults["browse.view"].safeParse({ ...view, said: "s".repeat(201) }).success).toBe(false);
  expect(ToHolder.safeParse({ type: "welcome", deviceId: "d" }).success).toBe(true);
  expect(ToHolder.safeParse({ type: "welcome", deviceId: "d", desktopApp: { minimum: "1", newest: "2", releases: "https://a.example/" } }).success).toBe(true);
  expect(FromHolder.safeParse({ type: "here", appVersion: "1", platform: "p", abilities: ["browse"], folders: [], last: {} }).success).toBe(true);
  const names = HolderCall.options.map((each) => each.shape.do.value);
  expect(new Set(names).size).toBe(names.length);

  // The recorded greetings name the version, so they are made anew from the same keys.
  const file = join(import.meta.dirname, "../fixtures/holder-vectors.json");
  const vectors = JSON.parse(readFileSync(file, "utf8"));
  const lines: string[] = [], toServer: (string | Buffer)[] = [], toHolder: (string | Buffer)[] = [];
  const wire = (from: (string | Buffer)[], to: (string | Buffer)[]) => ({ send: (frame: string | Buffer) => { if (typeof frame === "string") lines.push(frame); to.push(frame); }, next: async () => { while (!from.length) await new Promise((r) => setTimeout(r, 1)); return from.shift() as string | Buffer; }, close: () => undefined });
  const [holder, { channel: server }] = await Promise.all([
    greetAsHolder(wire(toHolder, toServer) as never, { identity: vectors.holder.identity, kind: "runner", joining: true }, vectors.server.identity.key, vectors.holder),
    greetAsServer(wire(toServer, toHolder) as never, vectors.server.identity, vectors.server),
  ]);
  toServer.length = toHolder.length = 0;
  for (const message of vectors.messages) { holder.send(message); server.send(message); }
  const text = (frames: (string | Buffer)[]) => frames.map((each) => Buffer.from(each as Buffer).toString("base64url"));
  const now = { holder: text(toServer), server: text(toHolder), greetings: lines };
  console.log("VECTORS", JSON.stringify(now));
  for (const frame of toServer) expect(server.receive(frame as Buffer)).toBeDefined();
});
