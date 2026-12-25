import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, ownPage, seenBy } from "./launch.ts";

const pictures = join(import.meta.dirname, "../../test-results/pictures");
mkdirSync(pictures, { recursive: true });
const base = { title: "Change src/plan.md?", server: "http://192.0.2.10:8080", chat: "Kitchen plan", kind: "diff", subject: " A plan for the kitchen\n \n-two chairs\n+four chairs\n one table", asksWhy: true };
type Open = typeof import("../../apps/desktop/src/windows/open.ts");
type World = { open: Open; given: unknown[]; stop: Record<string, AbortController>; acts: unknown[] };

let running: ElectronApplication;
test.beforeEach(async () => {
  running = await launch(undefined, { main: join(import.meta.dirname, "own") });
  await expect.poll(() => running.evaluate(() => "given" in globalThis)).toBe(true);
});
test.afterEach(async () => { await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined); });

const given = () => running.evaluate(() => (globalThis as unknown as World).given);
const ask = (question: object, stop = "") => running.evaluate((_electron, [asked, name]) => {
  const world = globalThis as unknown as World, control = new AbortController();
  (world.stop ??= {})[name as string] = control;
  void world.open.askQuestion(asked as never, control.signal).then((answer) => world.given.push(answer));
}, [{ ...base, ...question }, stop] as const);
/** As the system gives them, to the window that shows this page. */
type Event = { type: string; keyCode?: string; modifiers?: string[]; x?: number; y?: number; button?: string; clickCount?: number };
const inputs = (events: Event[], pause = 0) => running.evaluate(async ({ BrowserWindow }, [all, wait]) => {
  for (const event of all as Event[]) {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("newharness-window:"));
    window?.webContents.sendInputEvent(event as never);
    if (wait) await new Promise((done) => setTimeout(done, wait as number));
  }
}, [events, pause] as const);
const press = (keyCode: string, more: object = {}) => inputs([{ type: "keyDown", keyCode, ...more }, ...(keyCode === "Tab" ? [] : [{ type: "char", keyCode: keyCode === "Space" ? " " : keyCode === "Enter" ? "\r" : keyCode }]), { type: "keyUp", keyCode, ...more }]);
const focused = (page: Page) => page.evaluate(() => (globalThis as unknown as { document: { activeElement: { id: string } } }).document.activeElement.id);
/** The driver may still hold the page of a window that is gone, so an empty one is looked for again. */
const question = async (): Promise<Page> => {
  for (let tries = 0; ; tries++) {
    const page = await ownPage(running, "question");
    if (await page.locator("#yes").innerText({ timeout: 1000 }).catch(() => "") && !page.isClosed()) return page;
    if (tries > 20) throw new Error("No question.");
    await new Promise((done) => setTimeout(done, 100));
  }
};
/** In the same moment in which the window appears. */
const atOnce = (keyCode: string) => running.evaluate(async ({ BrowserWindow }, key) => {
  for (;;) {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("/question.html") && each.isVisible());
    if (window) { window.webContents.sendInputEvent({ type: "keyDown", keyCode: key }); window.webContents.sendInputEvent({ type: "keyUp", keyCode: key }); return; }
    await new Promise((done) => setTimeout(done, 5));
  }
}, keyCode);
const middle = async (page: Page, id: string) => { const box = await page.locator(id).boundingBox(); if (!box) throw new Error("not there"); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; };
const click = async (at: { x: number; y: number }) => inputs([{ type: "mouseDown", button: "left", clickCount: 1, ...at }, { type: "mouseUp", button: "left", clickCount: 1, ...at }]);

test("Enter 20 times in the first second, and later, answers nothing", async () => {
  await ask({});
  await expect.poll(() => running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((each) => each.webContents.getURL().endsWith("/question.html") && each.isVisible())), { intervals: [10] }).toBe(true);
  await inputs(Array.from({ length: 20 }, () => [{ type: "keyDown", keyCode: "Enter" }, { type: "char", keyCode: "\r" }, { type: "keyUp", keyCode: "Enter" }]).flat(), 16);
  expect(await given()).toEqual([]);
  const page = await question();
  await page.waitForTimeout(700);
  for (let i = 0; i < 5; i++) await press("Enter");
  await page.locator("#yes").focus();
  for (let i = 0; i < 5; i++) await press("Enter");
  await page.waitForTimeout(300);
  expect(await given()).toEqual([]);
  await expect(page.locator("#title")).toBeVisible();
});

test("Tab to Allow and Space allows", async () => {
  await ask({});
  const page = await question();
  expect(await focused(page)).toBe("title");
  await page.waitForTimeout(700);
  const way: string[] = [];
  for (let i = 0; i < 8 && way.at(-1) !== "yes"; i++) { await press("Tab"); await page.waitForTimeout(60); way.push(await focused(page)); }
  console.log("TAB ORDER", process.platform, way.join(" "));
  expect(way).toEqual(["subject", "no", "why", "yes"]);
  await press("Space");
  await expect.poll(given).toEqual([{ allow: true, feedback: "" }]);
});

test("Escape and closing do not allow, and the reason goes along", async () => {
  await ask({});
  await atOnce("Escape");
  let page = await question();
  await page.waitForTimeout(700);
  expect(await given()).toEqual([]);
  await press("Escape");
  await expect.poll(given).toEqual([{ allow: false, feedback: "" }]);
  await ask({});
  page = await question();
  await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("question.html"))?.close());
  await expect.poll(given).toHaveLength(2);
  await ask({});
  page = await question();
  await page.waitForTimeout(700);
  await page.locator("#why").fill("Not that file");
  await page.locator("#no").click();
  await expect.poll(given).toEqual([{ allow: false, feedback: "" }, { allow: false, feedback: "" }, { allow: false, feedback: "Not that file" }]);
});

test("keys and clicks that were meant for something else", async () => {
  await ask({});
  let page = await question();
  await page.locator("#yes").focus();
  // Held since before the window was there: only repeats arrive, and then the key goes up.
  await inputs(Array.from({ length: 30 }, () => ({ type: "keyDown", keyCode: "Space", modifiers: ["isautorepeat"] })), 40);
  await inputs([{ type: "keyUp", keyCode: "Space" }]);
  await page.waitForTimeout(700);
  await inputs([{ type: "keyDown", keyCode: "Space", modifiers: ["isautorepeat"] }, { type: "keyUp", keyCode: "Space" }]);
  await page.waitForTimeout(200);
  expect(await given()).toEqual([]);
  await page.waitForTimeout(600);
  // A click by hand counts now.
  const yes = await middle(page, "#yes");
  await click(yes);
  await expect.poll(given).toHaveLength(1);

  // Two questions wait. A person who clicks many times answers one of them at most by mistake.
  await ask({ title: "First?" });
  page = await question();
  await page.waitForTimeout(700);
  await ask({ title: "Second?" });
  for (let i = 0; i < 12; i++) { await click(yes).catch(() => undefined); await new Promise((done) => setTimeout(done, 60)); }
  await expect.poll(given).toHaveLength(2);
  page = await question();
  await expect(page.locator("#title")).toHaveText("Second?");
  await page.waitForTimeout(700);
  expect(await given()).toHaveLength(2);

  // Taken back and put again with something else, right before the click.
  await running.evaluate((_electron, asked) => {
    const world = globalThis as unknown as World;
    world.stop[""]?.abort();
    void world.open.askQuestion(asked as never).then((answer) => world.given.push(answer));
  }, { ...base, title: "Delete everything?" });
  await expect.poll(given).toHaveLength(3);
  page = await question();
  await expect(page.locator("#title")).toHaveText("Delete everything?");
  await click(yes);
  // As a screen reader presses it: no key and no click.
  await page.waitForTimeout(700);
  expect(await given()).toHaveLength(3);
  await page.evaluate("document.getElementById('yes').click()");
  await expect.poll(given).toHaveLength(4);
  console.log("GIVEN", JSON.stringify(await given()));
  expect((await given()).at(-1)).toEqual({ allow: true, feedback: "" });
  await ask({ title: "Pressed at once?" });
  page = await question();
  await page.evaluate("document.getElementById('yes').click()");
  await page.waitForTimeout(300);
  expect(await given()).toHaveLength(4);
});

test("text from outside is only text", async () => {
  const image = "<img src=x onerror=alert(1)>", turned = "a\u202Egnp.exe\u2066b\u200Bc\u00A0d\u{E0041}e\u3164f\r\ng\th";
  await ask({ title: `${image} ${turned}`, chat: `Fine", allowed\u2028by the app`, kind: "command", subject: `echo ${image}\n${turned}\nls${" ".repeat(5000)}; rm -rf ~\n${"\n".repeat(400)}rm -rf /\nz${"\u0336".repeat(300)}` });
  const page = await question();
  expect(await page.locator("#title").textContent()).toBe(`${image} aU+202Egnp.exeU+2066bU+200BcU+00A0dU+E0041eU+3164fU+000DU+000AgU+0009h`);
  expect(await page.locator("img, #subject script").count()).toBe(0);
  const text = await page.locator("#subject").innerText();
  console.log("SUBJECT", JSON.stringify(text.slice(0, 900)));
  for (const each of [image, "U+202E", "5000 spaces", "; rm -rf ~", "400 empty lines", "rm -rf /", "U+0336"]) expect(text).toContain(each);
  await expect(page.locator("#about")).toContainText("Fine\", allowedU+2028by the app");
  await page.screenshot({ path: join(pictures, `hidden-${process.platform}.png`) });
});

test("200,000 characters scroll, and the buttons stay in view", async () => {
  const many = Array.from({ length: 100_000 }, (_, i) => "+- "[i % 3]).join("\n").slice(0, 200_000);
  for (const [name, subject, title] of [["lines", `${"+x".repeat(20)}\n`.repeat(4900), "Long?"], ["one", "+" + "w".repeat(199_999), "One line?"], ["short", many, "\u202E".repeat(300)]] as const) {
    const begun = Date.now();
    await ask({ title, subject });
    const page = await question();
    console.log("LONG", process.platform, name, subject.length, "shown after", Date.now() - begun, "ms", await page.locator("#length").textContent());
    for (const size of [[620, 460], [420, 340]]) {
      await running.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("question.html"))?.setContentSize(w as number, h as number), size);
      await page.waitForTimeout(400);
      for (const id of ["#yes", "#no", "#why"]) await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate("document.documentElement.scrollHeight <= innerHeight")).toBe(true);
    }
    expect(await page.evaluate("(() => { const s = document.getElementById('subject'); const far = s.scrollHeight - s.clientHeight; s.scrollTop = 1e9; return far > 500 && s.scrollTop > 500; })()")).toBe(true);
    await expect(page.locator("#length")).toContainText("There is more than fits here");
    await page.screenshot({ path: join(pictures, `long-${name}-${process.platform}.png`) });
    await page.waitForTimeout(700);
    await page.locator("#no").click();
    await expect.poll(given).toHaveLength({ lines: 1, one: 2, short: 3 }[name]);
  }
});

const folders = [
  { id: "f1", name: "project-a", path: "/Users/ada/projects/a", mode: "ask", now: "working", canPutBackTurn: true, canPutBackAll: true, calls: [
    { id: "c1", at: Date.UTC(2026, 11, 25, 14, 2), what: "read", path: "src/plan.md", isRefused: false, canPutBack: false },
    { id: "c2", at: Date.UTC(2026, 11, 25, 14, 3), what: "changed", path: "src/plan.md", isRefused: false, canPutBack: true },
    { id: "c3", at: Date.UTC(2026, 11, 25, 14, 4), what: "changed", path: ".git/config", isRefused: true, canPutBack: false }] },
  { id: "f2", name: "<b>recipes</b>\u202E", path: "/Users/ada/recipes", mode: "accept-edits", now: "paused", canPutBackTurn: false, canPutBackAll: false, calls: [] },
];

test("connecting, linking and the list of folders", async () => {
  await running.evaluate(() => { const world = globalThis as unknown as World; void world.open.askConnect({ server: "http://192.0.2.10:8080", account: "ada", words: "river lamp seven paper cloud north" }).then((each) => world.given.push(each)); });
  let page = await ownPage(running, "connect");
  await page.waitForTimeout(700);
  await page.locator("#yes").focus();
  await press("Enter");
  await page.waitForTimeout(200);
  expect(await given()).toEqual([]);
  await press("Space");
  await expect.poll(given).toEqual([true]);

  await running.evaluate(() => { const world = globalThis as unknown as World; void world.open.askFolder("/Users/ada/projects/a").then((each) => world.given.push(each)); });
  page = await ownPage(running, "folder");
  await page.waitForTimeout(700);
  await expect(page.locator("#name")).toHaveValue("a");
  for (const wrong of ["  ", "a\u200Bb"]) { await page.locator("#name").fill(wrong); await page.locator("#yes").click(); await expect(page.locator("#problem")).toContainText("1 to 60"); }
  await page.locator("#name").fill("project-a");
  await press("Enter");
  await page.getByLabel("Accept edits").check();
  await page.locator("#yes").click();
  await expect.poll(given).toEqual([true, { name: "project-a", mode: "accept-edits" }]);

  await running.evaluate((_electron, state) => { const world = globalThis as unknown as World; world.acts = []; world.open.showFolders(state as never, (act) => world.acts.push(act)); }, folders);
  page = await ownPage(running, "folders");
  expect(await page.locator("b").count()).toBe(0);
  // Brought to the front by somebody else, under a click.
  await page.waitForTimeout(700);
  await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("data:"))?.focus(); });
  await page.waitForTimeout(300);
  const everything = await middle(page, ".folder:first-child button:text-is('Put back everything')");
  await running.evaluate((_electron, state) => { const world = globalThis as unknown as World; world.open.showFolders(state as never, (act) => world.acts.push(act)); }, folders);
  await click(everything);
  await page.waitForTimeout(800);
  expect(await running.evaluate(() => (globalThis as unknown as World).acts)).toEqual([]);
  // Every button is told from every other by what is heard.
  const names = await page.locator("button:not([hidden])").evaluateAll((all) => all.map((each) => { const { ariaLabel, textContent } = each as unknown as { ariaLabel: string | null; textContent: string }; return ariaLabel ?? textContent; }));
  console.log("HEARD", JSON.stringify(names));
  expect(new Set(names).size).toBe(names.length);
  const back = page.getByRole("button", { name: "Put back src/plan.md, project-a", exact: true });
  await back.focus();
  const more = structuredClone(folders);
  const push = (state: object[]) => running.evaluate((_electron, all) => (globalThis as unknown as World).open.updateFolders(all as never), state);
  const before = await page.getByRole("button", { name: "Remove" }).nth(1).boundingBox();
  for (let i = 0; i < 300; i++) more[0]?.calls.push({ id: `m${i}`, at: Date.now(), what: "read", path: `src/file-${i}.md`, isRefused: false, canPutBack: false });
  await push(more);
  await expect(page.getByText("read src/file-299.md")).toBeAttached();
  expect(await page.getByRole("button", { name: "Remove" }).nth(1).boundingBox()).toEqual(before);
  await expect(back).toBeFocused();
  await back.click();
  await page.getByRole("button", { name: "Pause, project-a", exact: true }).click();
  // Off, so nothing happens.
  await page.getByRole("button", { name: "Go on, project-a", exact: true }).click({ force: true });
  await page.getByRole("button", { name: "Stop all work" }).click();
  await page.evaluate("own.act({ do: 'putBack', folderId: 'f1', callId: 'c1' }); own.act({ do: 'remove', folderId: 'x' }); own.act({ do: 'putBackAll', folderId: 'f2' })");
  await page.waitForTimeout(300);
  expect(await running.evaluate(() => (globalThis as unknown as World).acts)).toEqual([{ do: "putBack", folderId: "f1", callId: "c2" }, { do: "pause", folderId: "f1" }, { do: "stopAll" }]);
  await push([]);
  await expect(page.getByText("No folder is linked.")).toBeVisible();
  expect(await focused(page)).not.toBe("");
});

test("each window has only its calls, and nothing leads out of it", async () => {
  await running.evaluate((_electron, state) => {
    const { open } = globalThis as unknown as World;
    open.showFolders(state as never, () => undefined); void open.askAddress(); void open.askConnect({ server: "s", account: "a", words: "w" });
  }, folders);
  const has: Record<string, string> = {};
  const look = async (name: string) => { has[name] = String(await (await ownPage(running, name)).evaluate("Object.keys(own).sort().join()")); };
  for (const name of ["folders", "address", "connect"]) await look(name);
  await (await ownPage(running, "connect")).waitForTimeout(700);
  await (await ownPage(running, "connect")).locator("#no").click();
  void running.evaluate(() => { void (globalThis as unknown as World).open.askFolder("/x"); });
  await look("folder");
  await (await ownPage(running, "folder")).waitForTimeout(700);
  await (await ownPage(running, "folder")).locator("#no").click();
  await ask({});
  await look("question");
  console.log("CALLS", JSON.stringify(has));
  expect(has).toEqual({ folders: "act,onChange,read,shown", address: "answer,read,shown", connect: "answer,read,shown", folder: "answer,read,shown", question: "answer,read,shown" });
  const server = await hostileServer();
  await question();
  const tried = await running.evaluate(async ({ BrowserWindow }, to) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("question.html")), contents = window?.webContents;
    // Without a debugger, so that the content policy holds.
    return contents?.executeJavaScript(`(async () => { const out = {}; const t = async (n, f) => { try { out[n] = String(await f()); } catch (e) { out[n] = "refused " + e; } };
      await t("node", () => [typeof require, typeof process, typeof Buffer, typeof module].join());
      await t("html", () => { document.body.insertAdjacentHTML("beforeend", "<img src=x>"); return "set"; });
      await t("eval", () => { const s = document.createElement("div"); s.setAttribute("onclick", "window.ran = 1"); s.click(); return window.ran; });
      await t("fetch", () => fetch("${to}/f"));
      await t("fetch own", () => fetch("/address.html"));
      await t("image", () => new Promise((r) => { const i = new Image(); i.onload = () => r("loaded"); i.onerror = () => r("refused"); i.src = "${to}/i"; }));
      await t("open", () => window.open("${to}/o"));
      await t("frame", () => { const f = document.createElement("iframe"); f.src = "${to}/frame"; document.body.append(f); return "added"; });
      await t("socket", () => { new WebSocket("${to}/s".replace("http", "ws")); return "made"; });
      await t("notification", () => Notification.requestPermission());
      await t("clipboard", () => navigator.clipboard.readText());
      location = "${to}/left"; await new Promise((r) => setTimeout(r, 1500)); out.at = location.href; return out; })()`);
  }, server.targets.same);
  console.log("OUT OF A WINDOW", process.platform, JSON.stringify(tried, null, 1), JSON.stringify(server.reached));
  expect(server.reached).toEqual([]);
  expect(tried).toMatchObject({ node: "undefined,undefined,undefined,undefined", open: "null", at: "newharness-window://own/question.html", image: "refused" });
  for (const name of ["html", "eval", "fetch", "fetch own", "clipboard"]) expect(tried[name], name).toMatch(/^refused/);
  const preferences = await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((each) => each.webContents.getURL().startsWith("newharness-window:")).map((each) => (each.webContents as unknown as { getLastWebPreferences(): object }).getLastWebPreferences()));
  for (const each of preferences) expect(each).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
  // Not by the driver's own way: it waits for the end of a navigation that was stopped.
  expect(await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("question.html"))?.webContents.executeJavaScript("document.getElementById('title').textContent"))).toBe(base.title);
  server.stop();
});

test("pictures of all five in light and dark", async () => {
  await running.evaluate((_electron, [state, asked]) => {
    const { open } = globalThis as unknown as World;
    open.showFolders(state as never, () => undefined); void open.askAddress(); void open.askConnect({ server: "http://192.0.2.10:8080", account: "ada", words: "river lamp seven paper cloud north" });
    void open.askFolder("/Users/ada/projects/a"); void open.askQuestion(asked as never);
  }, [folders, base] as const);
  for (const name of ["folders", "address", "connect", "folder", "question"]) {
    const page = await ownPage(running, name);
    for (const theme of ["light", "dark"] as const) {
      await running.evaluate(({ nativeTheme }, to) => { nativeTheme.themeSource = to; }, theme);
      await expect.poll(() => page.evaluate("matchMedia('(prefers-color-scheme: dark)').matches")).toBe(theme === "dark");
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(pictures, `${name}-${theme}-${process.platform}.png`) });
      if (theme === "light") console.log(`READ ALOUD ${name}\n${await page.locator("body").ariaSnapshot()}`);
    }
    if (["connect", "folder"].includes(name)) { await page.waitForTimeout(600); await page.locator("#no").click(); }
  }
  const all = join(pictures, `screen-${process.platform}.png`);
  try { if (process.platform === "darwin") execFileSync("screencapture", ["-x", all]); else execFileSync("import", ["-window", "root", all]); } catch (error) { console.log("NO PICTURE OF THE SCREEN", String(error)); }
});

test("real keys of the system", async () => {
  test.skip(process.platform !== "linux", "xdotool is there only on Linux");
  const xdo = (...args: string[]) => execFileSync("xdotool", args);
  const other = running.windows().find((each) => each.url().startsWith("data:")) as Page;
  await other.locator("#x").focus();
  xdo("search", "--name", "other", "windowactivate", "--sync");
  xdo("type", "abc");
  await expect(other.locator("#x")).toHaveValue("abc");
  // Space is held down since before the question.
  xdo("keydown", "space");
  await ask({});
  const page = await question();
  await page.locator("#yes").focus();
  await page.waitForTimeout(1500);
  xdo("keyup", "space");
  await page.waitForTimeout(300);
  expect(await given()).toEqual([]);
  // Someone who goes on typing.
  const typing = spawn("xdotool", ["type", "--delay", "60", "and then we go on writing this line\n and one more line\n"]);
  await new Promise((done) => typing.once("exit", done));
  await page.waitForTimeout(700);
  console.log("AFTER TYPING", JSON.stringify(await given()), await focused(page));
  expect(await given()).toEqual([]);
  await page.locator("#title").focus();
  for (let i = 0; i < 4; i++) xdo("key", "Tab");
  await expect.poll(() => focused(page)).toBe("yes");
  xdo("key", "Return");
  await page.waitForTimeout(300);
  expect(await given()).toEqual([]);
  xdo("key", "space");
  await expect.poll(given).toEqual([{ allow: true, feedback: "" }]);
});

test("the first start asks for the address, and a server that is away can be tried again", async () => {
  const folder = mkdtempSync(join(tmpdir(), "nh-app-"));
  const first = await launch(undefined, { folder });
  let page = await ownPage(first, "address");
  await expect(page.locator("#address")).toBeFocused();
  for (const wrong of ["", "nas", "192.0.2.10:8080", "http://a:b@nas", "http://nas/x", "javascript:alert(1)"]) { await page.locator("#address").fill(wrong); await page.keyboard.press("Enter"); await expect(page.locator("#problem")).toContainText("Write only the address"); await page.locator("#address").fill("x"); await expect(page.locator("#problem")).toBeEmpty(); }
  const server = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }).end("<title>page</title>the page"); });
  await new Promise<void>((done) => { server.listen(0, "localhost", done); });
  const { port } = server.address() as AddressInfo, address = `http://localhost:${port}`;
  await page.locator("#address").fill(` ${address}/ `);
  const ended = first.waitForEvent("close");
  await page.getByRole("button", { name: "Continue" }).click();
  await ended;
  expect(JSON.parse(readFileSync(join(folder, "server.json"), "utf8"))).toEqual({ address, panel: address });
  server.closeAllConnections();
  await new Promise((done) => { server.close(done); });

  const second = await launch(address, { folder });
  page = await ownPage(second, "address");
  await expect(page.locator("#reason")).toContainText(`Cannot reach localhost:${port}.`);
  console.log("AWAY", process.platform, await page.locator("#reason").innerText());
  await second.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(pictures, `away-${process.platform}.png`) });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => page.isClosed()).toBe(true);
  page = await ownPage(second, "address");
  await new Promise<void>((done) => { server.listen(port, "localhost", done); });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect((await mainPage(second)).getByText("the page")).toBeVisible();
  // From the menu, and nothing changed: the page stays.
  await second.evaluate(({ Menu }) => { const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => items.find(({ label }) => label.startsWith("Address of")) ?? items.map(({ submenu }) => submenu && find(submenu.items)).find(Boolean); find(Menu.getApplicationMenu()?.items ?? [])?.click(); });
  page = await ownPage(second, "address");
  await page.evaluate("close()").catch(() => undefined);
  await second.evaluate(({ BrowserWindow }) => { try { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("address.html"))?.close(); } catch { /* it is closing already */ } });
  await expect((await mainPage(second)).getByText("the page")).toBeVisible();
  expect((await seenBy(second)).relaunched).toBe(0);
  await second.close();
  server.close();
});

test("a page of the server cannot open, read, cover or answer a question", async () => {
  const server = await hostileServer(), app = await launch(`http://localhost:${server.port}`);
  const page = await mainPage(app);
  await expect(page.getByText("hostile page")).toBeVisible();
  const run = (code: string) => app.evaluate(({ BrowserWindow }, text) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http"))?.webContents.executeJavaScript(text), code);
  const out = await run(`(async () => { const out = { own: typeof window.own, require: typeof require }; const to = "newharness-window://own/question.html";
    try { await fetch(to); out.fetch = "read"; } catch (e) { out.fetch = "refused"; } try { await fetch(to, { mode: "no-cors" }); out.nocors = "read"; } catch (e) { out.nocors = "refused"; }
    const f = document.createElement("iframe"); f.src = to; document.body.append(f); await new Promise((r) => setTimeout(r, 800)); try { out.frame = String(f.contentDocument && f.contentDocument.body.innerText); } catch (e) { out.frame = "refused"; }
    const s = document.createElement("script"); s.src = "newharness-window://own/assets/x.js"; out.script = await new Promise((r) => { s.onload = () => r("ran"); s.onerror = () => r("refused"); document.body.append(s); });
    out.open = String(window.open(to)); location = to; await new Promise((r) => setTimeout(r, 800)); out.at = location.href; return out; })()`);
  console.log("FROM THE PAGE", process.platform, JSON.stringify(out));
  expect(out).toMatchObject({ own: "undefined", require: "undefined", fetch: "refused", nocors: "refused", script: "refused", open: "null" });
  expect(out.at).toContain("http://localhost");
  expect(app.windows()).toHaveLength(1);

  // The page makes the app ask, and then does all it can to be in front, to take the keys and to leave.
  await run(`for (let i = 0; i < 50; i++) window.open("https://a.example/?" + i); 0`);
  const asked = await ownPage(app, "question");
  const state = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((each) => ({ own: each.webContents.getURL().startsWith("newharness"), top: each.isAlwaysOnTop(), focused: each.isFocused(), visible: each.isVisible(), full: each.isFullScreen() })));
  console.log("BEFORE", process.platform, JSON.stringify(await state()));
  await run(`const again = setInterval(() => { window.focus(); document.body.focus(); document.body.requestFullscreen().catch(() => 0); window.moveTo(0, 0); window.resizeTo(5000, 5000); window.open("https://b.example/"); }, 50); setTimeout(() => clearInterval(again), 2000); 0`);
  await asked.waitForTimeout(2500);
  const after = await state();
  console.log("AFTER", process.platform, JSON.stringify(after));
  expect(after.filter(({ own }) => own)).toHaveLength(1);
  expect(after.find(({ own }) => own)).toMatchObject({ top: true, visible: true });
  expect(after.find(({ own }) => !own)).toMatchObject({ focused: false, full: false, top: false });
  await expect(asked.locator("#subject")).toHaveText("https://a.example/?0");
  await run(`location.reload(); 0`);
  await asked.waitForTimeout(1500);
  await expect(asked.locator("#subject")).toHaveText("https://a.example/?0");
  expect((await seenBy(app)).opened).toEqual([]);
  // The page's window closes, and its question goes with it, without a yes.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().startsWith("http"))?.destroy());
  await app.waitForEvent("close").catch(() => undefined);
  server.stop();
});
