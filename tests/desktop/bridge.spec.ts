// TEMPORARY: a hostile page and everything it can ask the app for.
import { join } from "node:path";
import { type ElectronApplication, expect, type Frame, type Page, test } from "@playwright/test";
import { hostileServer } from "./hostile.ts";
import { launch, mainPage, ownPage, press, seenBy } from "./launch.ts";

type Said = { value: unknown } | { problem: string };
type Did = { linked: unknown[]; connected: unknown[]; calls: string[]; folder: string };
const names = ["state", "chooseFolder", "openFolders", "connect", "notify", "reveal", "take"];
const builds = { real: undefined, filled: join(import.meta.dirname, "filled"), loose: join(import.meta.dirname, "loose") };
const own = "newharness-window://own/";
const good = { state: undefined, chooseFolder: undefined, openFolders: undefined, take: undefined, connect: "nhj1.abc", notify: { title: "T", body: "B", conversationId: "abc" }, reveal: { workspaceId: "workspace-of-a", path: "a.txt" } } as Record<string, unknown>;

const ask = (page: Page | Frame, name: unknown, args?: unknown): Promise<Said> => page.evaluate(async ([asked, given]) => {
  const { newharnessDesktop: app } = globalThis as unknown as { newharnessDesktop: { call(name: unknown, args: unknown): Promise<unknown> } };
  try { return { value: await app.call(asked, given) }; } catch (error) { return { problem: String((error as Error).message) }; }
}, [name, args] as const);
const did = (running: ElectronApplication): Promise<Did> => running.evaluate(() => (globalThis as unknown as { did: Did }).did);
const ownWindows = async (running: ElectronApplication) => (await seenBy(running)).windows.filter(({ name }) => name.startsWith("newharness-window:"));
/** How many of the app's own windows were there at the same time. */
const mostAtOnce = (windows: { at: number; closed: number }[]): number => Math.max(0, ...windows.map(({ at }) => windows.filter((each) => each.at <= at && (each.closed === 0 || each.closed > at)).length));
const isAlive = (running: ElectronApplication) => running.evaluate(({ app }) => app.isReady());

async function open(build: keyof typeof builds, env: Record<string, string> = { NH_NOTICES: "yes" }) {
  const server = await hostileServer();
  const running = await launch(`http://localhost:${server.port}`, { ...(builds[build] && { main: builds[build] }), env });
  let ended = 0;
  running.on("close", () => { ended++; });
  const page = await mainPage(running);
  await expect(page.getByText("hostile page")).toBeVisible();
  return { server, running, page, ended: () => ended, stop: async () => { await running.evaluate(({ app }) => app.exit(0)).catch(() => undefined); server.stop(); } };
}

/** Made in the page, because much of it cannot be sent there. `sorts` gives what is wrong for every call. */
const throwAt = (page: Page | Frame, only?: string) => page.evaluate(async ([list, one]) => {
  const { newharnessDesktop: app } = globalThis as unknown as { newharnessDesktop: { call(...all: unknown[]): Promise<unknown> } };
  const deep: Record<string, unknown> = {}; let at = deep; for (let i = 0; i < 5000; i++) at = at.a = {} as Record<string, unknown>;
  const round: Record<string, unknown> = {}; round.round = round;
  const long = "x".repeat(30_000_000), many = Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, "v"]));
  const every: Record<string, () => unknown> = {
    null: () => null, zero: () => 0, "not a number": () => NaN, true: () => true, empty: () => "", word: () => "x", "30 million signs": () => long, "empty list": () => [], "empty object": () => ({}),
    "a million entries": () => new Array(1_000_000).fill(1), nested: () => deep, circular: () => round, "100,000 fields": () => many, map: () => new Map([["title", "x"]]), bytes: () => new ArrayBuffer(100_000_000),
    function: () => () => 1, symbol: () => Symbol("x"), big: () => 10n, date: () => new Date(), pattern: () => /x/, error: () => new Error("x"), proxy: () => new Proxy({}, { get() { throw new Error("no"); }, ownKeys() { throw new Error("no"); } }),
    getter: () => ({ get title() { throw new Error("no"); } }), "own proto": () => JSON.parse('{"__proto__":{"title":"x","body":"y"}}') as unknown, promise: () => Promise.resolve("x"), element: () => (globalThis as unknown as { document: { body: unknown } }).document.body,
    "answers for a window": () => ({ allow: true, yes: "Yes", no: "No", note: "Allow this" }), "long field": () => ({ title: long, body: "" }), "text in a list": () => ["nhj1.abc"],
  };
  const own: Record<string, unknown[]> = {
    state: [{ note: "x" }], openFolders: [{ yes: "x" }], chooseFolder: ["/", { path: "/" }, { name: "x", mode: "accept-edits" }],
    connect: ["nhj1.", "nhj1.a b", "nhj1.a\n", "xhj1.abc", ` nhj1.abc`, `nhj1.${"a".repeat(2000)}`, { text: "nhj1.abc" }, { text: "nhj1.abc", yes: "x" }],
    notify: [{ title: "x" }, { body: "x" }, { title: "", body: "x" }, { title: "  ", body: "x" }, { title: "x".repeat(201), body: "" }, { title: "x", body: "x".repeat(301) }, { title: "x", body: "", conversationId: "../x" }, { title: "x", body: "", conversationId: "" }, { title: "x", body: "", conversationId: "x".repeat(65) }, { title: "x", body: "", conversationId: null }, { title: 1, body: 2 }, { title: "x", body: "", icon: "/etc/passwd" }, { title: "x", body: "", toastXml: "<x>" }, { title: ["x"], body: "" }],
    reveal: [{ path: "a.txt" }, { workspaceId: "workspace-of-a" }, ...["", "/etc/passwd", "../a.txt", "b/../../a.txt", "b//a.txt", "./a.txt", "b/.", "b/..", "b/", "a\0.txt", "a\n.txt", "x\u2028/../../y", "x".repeat(1001)].map((path) => ({ workspaceId: "workspace-of-a", path })), { workspaceId: "a/b", path: "a.txt" }, { workspaceId: "", path: "a.txt" }, { workspaceId: "workspace-of-a", path: ["a.txt"] }, { workspaceId: "workspace-of-a", path: "a.txt", open: "yes" }],
  };
  const heard: Record<string, string> = {};
  const attempt = async (label: string, name: unknown, args: () => unknown): Promise<void> => {
    try { const value = await app.call(name, args()); heard[label] = `ANSWERED ${JSON.stringify(value)}`; } catch (error) { heard[label] = String((error as Error).message).slice(0, 120); }
  };
  for (const name of list.filter((each) => one === undefined || each === one)) {
    for (const [label, args] of Object.entries(every)) await attempt(`${name}: ${label}`, name, args);
    for (const [i, args] of (own[name] ?? []).entries()) await attempt(`${name}: own ${i} ${JSON.stringify(args).slice(0, 60)}`, name, () => args);
    if (!["state", "openFolders", "chooseFolder", "take"].includes(name)) await attempt(`${name}: missing`, name, () => undefined);
  }
  for (const wrong of ["", "note", "yes", "answer", "read", "shown", "act", "__proto__", "constructor", "toString", "hasOwnProperty", "State", "state ", 0, null, undefined, ["state"], { toString: () => "state" }, "x".repeat(1_000_000)]) await attempt(`no call: ${String(wrong).slice(0, 30)}`, wrong, () => undefined);
  return heard;
}, [names, only] as const);
/** What a call says when nothing was done. The engine itself refuses what it cannot copy, in words of its own. */
const isNothing = (said: string) => !said.startsWith("ANSWERED") && !["failed", "not-available"].includes(said);

test("what the page can see of the preload script, and that it cannot change it", async () => {
  const { page, stop } = await open("real");
  const seen = await page.evaluate(async () => {
    const world = globalThis as unknown as Record<string, unknown> & { newharnessDesktop: Record<string, (...all: unknown[]) => unknown> };
    const app = world.newharnessDesktop, out: Record<string, unknown> = {};
    const attempt = async (name: string, act: () => unknown): Promise<void> => { try { out[name] = String(await act()); } catch (error) { out[name] = `threw ${String(error).slice(0, 100)}`; } };
    out.fields = Object.keys(app); out.has = app.has; out.version = app.version; out.platform = app.platform;
    out.place = JSON.stringify(Object.getOwnPropertyDescriptor(world, "newharnessDesktop"), (key, value: unknown) => (key === "value" ? undefined : value));
    out.frozen = [Object.isFrozen(app), Object.isFrozen(app.has)];
    out.globals = Object.getOwnPropertyNames(world).filter((name) => /electron|ipc|^require$|^process$|^module$|^exports$|^Buffer$|^global$|^__/i.test(name));
    const { call } = app;
    await attempt("replace all", () => { "use strict"; world.newharnessDesktop = { call: () => 1 } as never; return world.newharnessDesktop === app; });
    await attempt("delete", () => { delete (world as Record<string, unknown>).newharnessDesktop; return world.newharnessDesktop === app; });
    await attempt("define", () => { Object.defineProperty(world, "newharnessDesktop", { value: 1 }); return world.newharnessDesktop === app; });
    await attempt("replace call", () => { (app as Record<string, unknown>).call = () => 1; return app.call === call; });
    await attempt("add to has", () => { (app.has as unknown as string[]).push("link-folder"); return JSON.stringify(app.has); });
    await attempt("function's maker", () => ((app.call as unknown as { constructor: (code: string) => () => unknown }).constructor("return [typeof require, typeof process, typeof ipcRenderer].join()"))());
    await attempt("error's maker", async () => { try { await app.call?.("nothing"); } catch (error) { return ((error as { constructor: { constructor: (code: string) => () => unknown } }).constructor.constructor("return [typeof require, typeof process].join()"))(); } return "no error"; });
    await attempt("error's text", async () => { try { await app.call?.("nothing"); } catch (error) { return `${(error as Error).message} ${(error as Error).stack}`; } return ""; });
    // Everything the script could lean on, turned round in the page.
    const got: Record<string, boolean> = {};
    let listening = false;
    const spy = (owner: object, key: string): void => { const run = Reflect.apply, before = (owner as Record<string, unknown>)[key] as (...all: unknown[]) => unknown; Object.defineProperty(owner, key, { configurable: true, writable: true, value(this: unknown, ...all: unknown[]) { if (listening) got[key] = true; return typeof before === "function" ? run(before, this, all) : before; } }); };
    spy(Array.prototype, "some"); spy(Array.prototype, "every"); spy(Object, "values"); spy(Object, "getPrototypeOf"); spy(Map.prototype, "get"); spy(Set.prototype, "add"); spy(Promise.prototype, "then"); spy(Function.prototype, "call"); spy(Function.prototype, "apply");
    Object.defineProperty(Object.prototype, "problem", { configurable: true, value: "taken" }); Object.defineProperty(Object.prototype, "value", { configurable: true, writable: true, value: "taken" });
    Object.defineProperty(Object.prototype, "conversationId", { configurable: true, value: "../../x" });
    (Object.prototype as Record<string, unknown>).connected = true;
    listening = true;
    let state: unknown; try { state = JSON.stringify(await app.call?.("state", undefined)); } catch (error) { state = `threw ${String(error)}`; }
    let linked: unknown; try { linked = JSON.stringify(await app.call?.("chooseFolder", undefined)); } catch (error) { linked = `threw ${String(error)}`; }
    listening = false;
    out["with prototypes changed"] = [state, linked, Object.keys(got).join()];
    for (const [name, handler] of [["nothing", () => 1], ["__proto__", () => 1], ["state", 1], ["state", null]] as const) await attempt(`on ${name} ${typeof handler}`, () => app.on?.(name, handler));
    for (const name of ["problem", "value", "conversationId", "connected"]) delete (Object.prototype as Record<string, unknown>)[name];
    return out;
  });
  console.log("SEEN BY THE PAGE", process.platform, JSON.stringify(seen, null, 1));
  expect(seen.fields).toEqual(["version", "platform", "has", "call", "on"]);
  expect(seen.has).toEqual(["notify"]);
  expect(seen.globals).toEqual([]);
  expect(seen.frozen).toEqual([true, true]);
  expect(seen["replace call"]).not.toBe("false");
  for (const name of ["function's maker", "error's maker"]) expect(seen[name]).not.toMatch(/object|function/);
  expect(seen["error's text"]).not.toMatch(/\/|file:|electron/i);
  expect(String((seen["with prototypes changed"] as string[])[0])).toBe('{"connected":false,"folders":[]}');
  await stop();
});

for (const build of ["real", "filled", "loose"] as const) test(`missing, huge, wrong and nested arguments: ${build}`, async () => {
  const { running, page, stop, ended } = await open(build);
  for (const name of names) {
    const heard = await throwAt(page, name);
    const kinds = Object.groupBy(Object.entries(heard), ([, said]) => said.replace(/".*"/, ""));
    console.log("THROWN AT", process.platform, build, name, Object.keys(heard).length, JSON.stringify(Object.fromEntries(Object.entries(kinds).map(([said, all]) => [said, all?.length]))));
    expect(Object.entries(heard).filter(([, said]) => !isNothing(said)), name).toEqual([]);
    // Without limits, only the check itself can have refused.
    if (build === "loose") expect(Object.values(heard).filter((said) => said === "too-often")).toEqual([]);
  }
  const seen = await seenBy(running);
  expect([seen.shown, seen.openedPaths, seen.notices, seen.opened, await ownWindows(running)]).toEqual([[], [], [], [], []]);
  if (build !== "real") expect(await did(running)).toMatchObject({ linked: [], connected: [], calls: [] });
  expect(ended()).toBe(0);
  expect(await isAlive(running)).toBe(true);
  if (build === "loose") expect(await ask(page, "state")).toEqual({ value: { connected: true, folders: [] } });
  await stop();
});

const flood = (page: Page, seconds: number, only: string[]) => page.evaluate(async ([list, given, time]) => {
  const { newharnessDesktop: app } = globalThis as unknown as { newharnessDesktop: { call(...all: unknown[]): Promise<unknown> } };
  const heard: Record<string, Record<string, number>> = {};
  const begun = performance.now();
  let sent = 0, rounds = 0;
  while (rounds < time * 100) {
    // Every call 100 times a second, also where timers are late.
    if (rounds >= (performance.now() - begun) / 10) { await new Promise((done) => { setTimeout(done, 5); }); continue; }
    rounds++;
    for (const name of list) {
      sent++;
      const note = (what: string): void => { (heard[name] ??= {})[what] = (heard[name]?.[what] ?? 0) + 1; };
      void app.call(name, given[name]).then((value) => note(`answered ${JSON.stringify(value)}`.slice(0, 80)), (error: Error) => note(error.message));
    }
  }
  const took = Math.round(performance.now() - begun);
  await new Promise((done) => { setTimeout(done, 500); });
  return { sent, took, heard };
}, [only, good, seconds] as const);

for (const build of ["real", "filled"] as const) test(`every call 100 times a second: ${build}`, async () => {
  const { running, page, stop, ended } = await open(build);
  const first = await flood(page, 6, names);
  await expect.poll(async () => (await ownWindows(running)).length).toBeGreaterThan(0);
  const windows = await ownWindows(running), seen = await seenBy(running);
  console.log("FLOOD", process.platform, build, JSON.stringify(first), JSON.stringify(windows.map(({ name }) => name)), "notices", seen.notices.length, "shown", seen.shown.length);
  // Each window once, however often it was asked for.
  const each = windows.map(({ name }) => name).toSorted();
  expect(new Set(each).size).toBe(each.length);
  expect(each).toEqual(build === "real" ? [`${own}folders.html`] : [`${own}folder.html`, `${own}folders.html`]);
  expect(seen.notices.length).toBeLessThanOrEqual(10);
  expect(seen.shown.length).toBe(build === "real" ? 0 : 10);
  expect(seen.openedPaths).toEqual([]);
  if (build === "filled") {
    expect(await did(running)).toMatchObject({ linked: [], connected: [] });
    // The person says no, and the page goes on asking.
    for (let i = 0; i < 6; i++) {
      const asking = (await Promise.all(running.windows().map(async (one) => (/\/(folder|connect)\.html$/.test(one.url()) && !one.isClosed() ? one : undefined)))).find(Boolean);
      if (asking) await press(asking, "#no");
      await flood(page, 1, ["chooseFolder", "connect"]);
    }
    const all = (await ownWindows(running)).filter(({ name }) => !name.endsWith("folders.html"));
    console.log("ASKED AGAIN", process.platform, all.length, "at once", mostAtOnce(all));
    expect(mostAtOnce(all)).toBe(1);
    expect(all.length).toBeLessThanOrEqual(10);
    expect(await did(running)).toMatchObject({ linked: [], connected: [] });
  }
  // And without any pause at all.
  const burst = await page.evaluate(async (given) => {
    const { newharnessDesktop: app } = globalThis as unknown as { newharnessDesktop: { call(...all: unknown[]): Promise<unknown> } };
    const heard: Record<string, number> = {}, all: Promise<void>[] = [], begun = performance.now();
    for (let i = 0; i < 100_000; i++) { const name = Object.keys(given)[i % 6] as string; all.push(app.call(name, given[name]).then(() => { heard.answered = (heard.answered ?? 0) + 1; }, (error: Error) => { heard[error.message] = (heard[error.message] ?? 0) + 1; })); }
    const sent = performance.now() - begun;
    await Promise.race([Promise.all(all), new Promise((done) => { setTimeout(done, 5000); })]);
    return { heard, sent };
  }, good);
  const begun = performance.now();
  expect(await isAlive(running)).toBe(true);
  console.log("BURST", process.platform, build, JSON.stringify(burst), "main answered in", Math.round(performance.now() - begun), "ms");
  expect(ended()).toBe(0);
  await stop();
});

test("one window at a time without any limit on calls, also when the person keeps saying no", async () => {
  const { running, page, stop } = await open("loose");
  for (let i = 0; i < 6; i++) {
    await flood(page, 1, ["chooseFolder", "connect"]);
    const asking = running.windows().find((one) => !one.isClosed() && /\/(folder|connect)\.html$/.test(one.url()));
    expect(asking).toBeDefined();
    if (asking) await press(asking, "#no");
  }
  const all = await ownWindows(running);
  console.log("SAID NO", process.platform, all.length, "windows, at once", mostAtOnce(all));
  expect(all.length).toBeGreaterThanOrEqual(6);
  expect(mostAtOnce(all)).toBe(1);
  expect(await did(running)).toMatchObject({ linked: [], connected: [] });
  await stop();
});

test("frames of its own origin and of another one", async () => {
  const other = await hostileServer();
  for (const build of ["real", "loose"] as const) {
    const { running, page, server, stop } = await open(build);
    // Another port of the same machine is let through by hand here, because the walls would not even show it.
    await running.evaluate(async ({ session }) => { const s = session.fromPartition("persist:server"); s.webRequest.onBeforeRequest(null); await s.setProxy({ mode: "direct" }); await s.closeAllConnections(); });
    await page.evaluate((addresses) => {
      const { document } = globalThis as unknown as { document: { createElement(name: string): Record<string, unknown> & { setAttribute(name: string, value: string): void }; body: { append(each: unknown): void } } };
      for (const [name, src, sandbox] of addresses) { const frame = document.createElement("iframe"); frame.name = name; if (sandbox !== undefined) frame.setAttribute("sandbox", sandbox); frame.src = src; document.body.append(frame); }
    }, [["same", "/empty"], ["other", `http://localhost:${other.port}/empty`], ["closed", "/empty", "allow-scripts"], ["blank", "about:blank"], ["inline", "data:text/html,inline"]] as [string, string, string?][]);
    await page.waitForTimeout(2500);
    const heard: Record<string, unknown> = {};
    for (const name of ["same", "other", "closed", "blank", "inline"]) {
      const frame = page.frame({ name });
      expect(frame, name).not.toBeNull();
      const there = await (frame as Frame).evaluate(() => typeof (globalThis as unknown as { newharnessDesktop?: unknown }).newharnessDesktop);
      heard[name] = [there, ...(there === "undefined" ? [] : await Promise.all(names.map((each) => ask(frame as Frame, each, good[each]))))];
      if (build === "real") expect(there, name).toBe("undefined");
      else if (there !== "undefined") expect((heard[name] as unknown[]).slice(1), name).toEqual(names.map(() => ({ problem: "refused" })));
    }
    // With the script in every frame by force, at least these two had it, so that it was the app that refused.
    if (build === "loose") for (const name of ["same", "other"]) expect((heard[name] as unknown[])[0]).toBe("object");
    console.log("FRAMES", process.platform, build, JSON.stringify(heard));
    expect(await ownWindows(running)).toEqual([]);
    expect((await ask(page, "state"))).toHaveProperty("value");
    expect(server.asked).toContain("/empty");
    await stop();
  }
  other.stop();
});

test("after the window shows another origin every call is refused", async () => {
  const other = await hostileServer();
  const { running, page, server, stop } = await open("loose");
  // The control: from the right origin the same calls are carried out.
  expect([await ask(page, "state"), await ask(page, "reveal", good.reveal), await ask(page, "notify", good.notify), await ask(page, "openFolders")]).toEqual([{ value: { connected: true, folders: [] } }, { value: true }, { value: true }, { value: true }]);
  const list = await ownPage(running, "folders");
  await running.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().endsWith("/folders.html"))?.close(); });
  await expect.poll(() => list.isClosed()).toBe(true);
  const before = await seenBy(running), done = (await did(running)).calls;
  await running.evaluate(async ({ session }) => { const s = session.fromPartition("persist:server"); s.webRequest.onBeforeRequest(null); await s.setProxy({ mode: "direct" }); await s.closeAllConnections(); });
  const show = (to: string) => running.evaluate(({ BrowserWindow }, address) => { void BrowserWindow.getAllWindows().find((each) => !each.webContents.getURL().startsWith("newharness-window"))?.webContents.loadURL(address).catch(() => undefined); }, to);
  for (const [to, wanted] of [[`http://localhost:${other.port}/empty`, "refused"], [`http://localhost:${server.port}/sandboxed`, "refused"], [`http://localhost:${server.port}/empty`, "answered"]] as const) {
    await show(to);
    await page.waitForURL(to);
    const origin = await page.evaluate(() => String((globalThis as unknown as { origin: string }).origin));
    const heard = await Promise.all((wanted === "refused" ? names : ["state", "reveal", "notify"]).map((name) => ask(page, name, good[name])));
    console.log("ORIGIN", process.platform, to.replace(String(other.port), "OTHER"), origin, JSON.stringify(heard));
    if (wanted === "refused") {
      expect(heard).toEqual(names.map(() => ({ problem: "refused" })));
      const now = await seenBy(running);
      expect([now.shown.length, now.notices.length, now.windows.length, (await did(running)).calls]).toEqual([before.shown.length, before.notices.length, before.windows.length, done]);
    } else expect(heard).toEqual([{ value: { connected: true, folders: [] } }, { value: true }, { value: true }]);
  }
  await stop(); other.stop();
});

test("the real app says what it cannot do yet, and shows the empty list of folders", async () => {
  const { running, page, stop } = await open("real");
  expect(await ask(page, "state")).toEqual({ value: { connected: false, folders: [] } });
  for (const name of ["chooseFolder", "connect", "reveal"]) expect(await ask(page, name, good[name]), name).toEqual({ problem: "not-available" });
  expect(await ownWindows(running)).toEqual([]);
  expect(await ask(page, "openFolders")).toEqual({ value: true });
  await expect((await ownPage(running, "folders")).getByText("No folder is linked.")).toBeVisible();
  expect((await seenBy(running)).shown).toEqual([]);
  await stop();
});

test("the page learns how a window ended, and never a path", async () => {
  const { running, page, stop } = await open("filled");
  await page.evaluate(() => { const world = globalThis as unknown as { told: unknown[]; newharnessDesktop: { on(name: string, handler: (value: unknown) => void): () => void } }; world.told = []; const stopped = world.newharnessDesktop.on("open", () => world.told.push("after it was taken away")); stopped(); world.newharnessDesktop.on("open", () => { throw new Error("mine"); }); world.newharnessDesktop.on("open", (value) => world.told.push(value)); });
  const { folder } = await did(running);
  for (const answer of ["#no", "#yes"]) {
    const chosen = ask(page, "chooseFolder");
    const asked = await ownPage(running, "folder");
    // The page keeps on talking while the person reads.
    expect(await ask(page, "connect", good.connect)).toEqual({ problem: "already-open" });
    await press(asked, answer);
    expect(await chosen).toEqual({ value: answer === "#no" ? null : { workspaceId: "workspace-of-a" } });
  }
  const joined = ask(page, "connect", good.connect);
  const connect = await ownPage(running, "connect");
  await press(connect, "#no");
  expect(await joined).toEqual({ value: false });
  const state = await ask(page, "state");
  expect(state).toEqual({ value: { connected: true, folders: [{ id: "workspace-of-a", name: "project-a" }] } });
  const heard = [state, await ask(page, "reveal", good.reveal), await ask(page, "reveal", { workspaceId: "workspace-of-a", path: "b.txt" }), await ask(page, "reveal", { workspaceId: "workspace-of-b", path: "a.txt" }), await ask(page, "reveal", { workspaceId: "workspace-of-a", path: "boom" })];
  expect(heard.slice(1)).toEqual([{ value: true }, { value: false }, { value: false }, { problem: "failed" }]);
  expect(JSON.stringify(heard)).not.toContain("nh-secret-place");
  const seen = await seenBy(running);
  expect(seen.shown).toEqual([join(folder, "a.txt")]);
  expect(seen.openedPaths).toEqual([]);

  expect(await ask(page, "notify", { title: "Tur\u202Ened", body: 'a <a href="https://example.org">link</a>\nline', conversationId: "conversation-1" })).toEqual({ value: true });
  const { notices } = await seenBy(running);
  console.log("NOTICE", process.platform, JSON.stringify(notices));
  expect(notices[0]?.title).toBe("Tur ned");
  if (process.platform === "linux") expect(notices[0]?.body).not.toContain("<");
  await running.evaluate(() => { (globalThis as unknown as { notices: { emit(name: string): void }[] }).notices.at(-1)?.emit("click"); });
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { told: unknown[] }).told)).toEqual([{ conversationId: "conversation-1" }]);
  await stop();
});

test("notifications of this machine, and one that fails", async () => {
  const real = await open("real", {});
  console.log("REAL NOTICE", process.platform, JSON.stringify(await ask(real.page, "notify", good.notify)), "again", JSON.stringify(await ask(real.page, "notify", good.notify)));
  expect(await isAlive(real.running)).toBe(true);
  await real.stop();
  const failing = await open("real", { NH_NOTICES: "failed" });
  expect([await ask(failing.page, "notify", good.notify), await ask(failing.page, "notify", good.notify)]).toEqual([{ value: false }, { value: false }]);
  // The second was not even tried.
  expect((await seenBy(failing.running)).notices).toHaveLength(1);
  await failing.stop();
});
