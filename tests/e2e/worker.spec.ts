import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { FeatureModule } from "../../packages/core/src/feature.ts";
import { featureModules } from "../../packages/core/src/features.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test as base } from "./helpers.ts";

/** What the server does to a request before it is answered as usual: hold it back until told otherwise, or answer with an error. */
type Trouble = { hold?: Promise<void>; status?: number; protocolVersion?: number };
type Site = { server: TestServer; at: string; webDir: string; trouble: Map<string, Trouble>; asked: string[] };

/** A server whose interface is a copy of the built one, so that a test can put a new version there. */
const test = base.extend<{ site: Site }>({
  serviceWorkers: "allow",
  // oxlint-disable-next-line no-empty-pattern
  site: async ({}, use) => {
    const webDir = join(mkdtempSync(join(tmpdir(), "nh-web-")), "dist");
    cpSync("apps/web/dist", webDir, { recursive: true });
    const trouble: Site["trouble"] = new Map(), asked: string[] = [];
    const troubles: FeatureModule = {
      name: "troubles", create: () => ({
        routes: [async (request, response, url) => {
          asked.push(`${request.method} ${url.pathname}`);
          const { hold, status, protocolVersion } = trouble.get(url.pathname) ?? trouble.get("everywhere") ?? {};
          await hold;
          if (status !== undefined) response.writeHead(status, { "content-type": "text/plain" }).end("Trouble.");
          else if (protocolVersion !== undefined) response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ state: "signed-in", protocolVersion }));
          else return false;
          return true;
        }],
      }),
    };
    const server = await startTestServer({ webDir, features: [troubles, ...featureModules], script: () => ({ text: "Hello from the model." }) });
    let running = true;
    const stop = server.stop;
    server.stop = async () => { if (running) { running = false; await stop(); } };
    await use({ server, at: `http://localhost:${server.port}/`, webDir, trouble, asked });
    await server.stop();
    rmSync(join(webDir, ".."), { recursive: true });
  },
});

const unreachable = (page: Page) => page.getByRole("heading", { name: "The server is not answering" });
const version = (page: Page) => page.evaluate("document.documentElement.dataset.version ?? 'first'");
const workers = (page: Page) => page.evaluate("navigator.serviceWorker.getRegistrations().then((all) => all.length)");
const caches = (page: Page) => page.evaluate("caches.keys()") as Promise<string[]>;
/** Every address in every cache, with what is kept there. */
const kept = (page: Page) => page.evaluate(`(async () => {
  const all = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      all.push({ address: request.url, from: response.url, headers: JSON.stringify([...response.headers]), text: await response.text() });
    }
  }
  return all;
})()`) as Promise<{ address: string; from: string; headers: string; text: string }[]>;
/** The worker answers for this page and has a copy of it. */
const ready = async (page: Page) => {
  await expect.poll(() => page.evaluate("navigator.serviceWorker.controller !== null")).toBe(true);
  await expect.poll(() => page.evaluate("caches.match('/index.html').then((copy) => copy !== undefined)")).toBe(true);
};
/** The mark that the build gave this version, as it stands in its worker. */
const mark = (webDir: string) => /assets-\$\{\w+\}`[^]*?=\w+\(`(\w{12})`\)/.exec(readFileSync(join(webDir, "sw.js"), "utf8"))![1]!;
/** The worker of this version has a cache of its own once it is there. */
const takenOver = (page: Page, webDir: string) => expect.poll(async () => (await caches(page)).includes(`assets-${mark(webDir)}`)).toBe(true);

async function signIn(page: Page, { server, at }: Site): Promise<void> {
  await page.goto(at);
  await page.getByLabel(/setup code/i).fill(server.setupCode());
  await page.getByLabel(/^username/i).fill("ada");
  for (const field of await page.locator("input[type=password]").all()) await field.fill(password);
  await page.keyboard.press("Enter");
  await expect(box(page)).toBeVisible();
}

/** Puts another version of the interface on the server. As in a new image, the files of the one before are gone. */
function update(webDir: string, name: string): void {
  const index = readFileSync(join(webDir, "index.html"), "utf8");
  const entry = /assets\/(index-[\w-]+)\.js/.exec(index)![1]!;
  const next = `index-${name}`;
  const before = mark(webDir);
  for (const file of readdirSync(join(webDir, "assets")).filter((each) => each.endsWith(".js"))) {
    const path = join(webDir, "assets", file);
    const text = readFileSync(path, "utf8");
    if (text.includes(`${entry}.js`)) writeFileSync(path, text.replaceAll(`${entry}.js`, `${next}.js`));
  }
  const main = readFileSync(join(webDir, "assets", `${entry}.js`), "utf8").replace(/^document\.documentElement\.dataset\.version="[^"]*";/, "");
  writeFileSync(join(webDir, "assets", `${next}.js`), `document.documentElement.dataset.version="${name}";${main}`);
  rmSync(join(webDir, "assets", `${entry}.js`));
  writeFileSync(join(webDir, "index.html"), index.replaceAll(entry, next));
  writeFileSync(join(webDir, "sw.js"), readFileSync(join(webDir, "sw.js"), "utf8").replaceAll(before, name.padEnd(12, "0")));
}

test("nothing of a person is ever kept, and after signing out nothing at all", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  site.server.model.script = (request) => request.messages.at(-1)?.role === "tool" ? { text: "The marmalade is ready." } : { calls: [{ name: "panel", args: { action: "create", title: "Marmalade", type: "html", content: "<h1>Marmalade</h1>" } }] };
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles([{ name: "marmalade.txt", mimeType: "text/plain", buffer: Buffer.from("marmalade secret") }, { name: "marmalade.png", mimeType: "image/png", buffer: readFileSync("apps/web/public/icon-192.png") }]);
  await send(page, "marmalade, please");
  await expect(page.getByRole("article").getByText("The marmalade is ready.")).toBeVisible();
  await page.getByRole("article").getByRole("button", { name: /^Marmalade/ }).click();
  await expect(page.locator("iframe.item-frame")).toBeVisible();
  // Once more through the worker from the beginning, at an address that names the chat and one that carries more.
  await page.reload();
  await expect(page.getByRole("article").getByText("The marmalade is ready.")).toBeVisible();
  await page.goto(`${site.at}?token=marmalade${new URL(page.url()).hash}`);
  await expect(page.getByRole("article").getByText("The marmalade is ready.")).toBeVisible();
  await page.evaluate("location.hash = '#/settings/general'");
  await expect(page.getByRole("radiogroup", { name: "Appearance" })).toBeVisible();

  const all = await kept(page);
  expect(all.length).toBeGreaterThan(3);
  for (const { address, from, headers, text } of all) {
    expect(new URL(address).pathname).toMatch(/^\/(assets\/[\w.-]+|index\.html)$/);
    expect(new URL(address).search).toBe("");
    expect(`${from} ${headers}`).not.toMatch(/marmalade|cookie/i);
    // The word is nowhere in the app itself, so it could only have come from this person.
    expect(text, address).not.toMatch(/marmalade/i);
  }
  // The copy of the page is held to the same content policy as the page.
  expect(all.find(({ address }) => address.endsWith("/index.html"))!.headers).toContain("default-src 'none'");

  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  await expect.poll(() => caches(page)).toEqual([]);
});

test("what a session leaves behind goes too when it is ended elsewhere", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  const { accounts } = site.server.core.services;
  accounts.endAllSessions(accounts.users()[0]!.id);
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  await expect.poll(() => caches(page)).toEqual([]);
});

test("without the server the page opens and says so", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  await site.server.stop();
  await page.reload();
  await expect(unreachable(page)).toBeVisible();
  if (process.env.NH_SCREENSHOTS) for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `test-results/no-server/${width}-${colorScheme}.png`, animations: "disabled" });
  }
  // Nobody who cannot be reached has taken the worker away.
  expect(await workers(page)).toBe(1);
  await page.reload();
  await expect(unreachable(page)).toBeVisible();
});

test("a server that is starting shows the page, which goes on once it is there", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  for (const path of ["/", "/index.html", "/api/session", "/sw.js"]) site.trouble.set(path, { status: 503 });
  await page.reload();
  await expect(unreachable(page)).toBeVisible();
  expect(await workers(page)).toBe(1);
  expect(await kept(page)).not.toEqual([]);
  site.trouble.clear();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(box(page)).toBeVisible();
});

test("far from the server, where nothing answers at all, the page opens and says so", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  let answer = (): void => undefined;
  site.trouble.set("everywhere", { hold: new Promise((resolve) => { answer = resolve; }) });
  await page.reload({ waitUntil: "commit" });
  await expect(unreachable(page)).toBeVisible({ timeout: 25_000 });
  site.trouble.clear();
  answer();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(box(page)).toBeVisible();
});

test("an error that is not the server's absence is shown as it is, and never kept", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  site.trouble.set("/", { status: 403 });
  await page.reload();
  await expect(page.getByText("Trouble.")).toBeVisible();
  site.trouble.clear();
  expect((await kept(page)).filter(({ text }) => text === "Trouble.")).toEqual([]);
});

test("a server that takes too long is not waited for, and its late answer counts the next time", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  update(site.webDir, "second");
  let answer = (): void => undefined;
  site.trouble.set("/", { hold: new Promise((resolve) => { answer = resolve; }) });
  // Its files are there still, although the server has them no more.
  await page.reload();
  await expect(box(page)).toBeVisible();
  expect(await version(page)).toBe("first");
  answer();
  await expect.poll(async () => (await kept(page)).some(({ address, text }) => address.endsWith("/index.html") && text.includes("index-second"))).toBe(true);
  site.trouble.set("/", { status: 503 });
  await page.reload();
  await expect(box(page)).toBeVisible();
  expect(await version(page)).toBe("second");
});

test("after an update one reload brings the new version, also from the page that says it is out of date", async ({ page, site }) => {
  let end = (): void => undefined;
  await page.routeWebSocket(/\/api\/protocol$/, (socket) => { socket.connectToServer(); end = () => void socket.close(); });
  await signIn(page, site);
  await ready(page);
  const old = mark(site.webDir);
  update(site.webDir, "second");
  // An update that changes nothing between page and server: the next visit has it.
  await page.reload();
  await expect(box(page)).toBeVisible();
  expect(await version(page)).toBe("second");
  await takenOver(page, site.webDir);
  expect(await caches(page)).toContain(`assets-${old}`);
  expect(await workers(page)).toBe(1);

  // And one after which the two no longer understand each other.
  update(site.webDir, "third");
  site.trouble.set("/api/session", { protocolVersion: 2 });
  end();
  await expect(page.getByRole("heading", { name: "This page is out of date" })).toBeVisible();
  // The copy of the old page is gone, so that a slow server cannot bring it back.
  await expect.poll(() => caches(page)).toEqual([]);
  site.trouble.clear();
  await page.getByRole("button", { name: "Reload the page" }).click();
  await expect(box(page)).toBeVisible();
  expect(await version(page)).toBe("third");
  await takenOver(page, site.webDir);
});

test("the files of the version before stay for a page left open, older ones go", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  const seen = [mark(site.webDir)];
  for (const name of ["second", "third"]) {
    update(site.webDir, name);
    seen.push(mark(site.webDir));
    await page.reload();
    await expect(box(page)).toBeVisible();
    await takenOver(page, site.webDir);
  }
  await expect.poll(async () => (await caches(page)).filter((name) => name !== "page")).toEqual(seen.slice(1).map((each) => `assets-${each}`));
  // The page still opens without the server, from what is left.
  await site.server.stop();
  await page.reload();
  await expect(unreachable(page)).toBeVisible();
  expect(await version(page)).toBe("third");
});

test("a server without a worker any more has it removed, and an error does not", async ({ page, site }) => {
  await signIn(page, site);
  await ready(page);
  site.trouble.set("/sw.js", { status: 503 });
  site.asked.length = 0;
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect.poll(() => site.asked).toContain("HEAD /sw.js");
  expect(await workers(page)).toBe(1);
  await ready(page);
  site.trouble.clear();
  rmSync(join(site.webDir, "sw.js"));
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect.poll(() => workers(page)).toBe(0);
  await page.reload();
  await expect(box(page)).toBeVisible();
  await expect.poll(() => caches(page)).toEqual([]);
  expect(await page.evaluate("navigator.serviceWorker.controller")).toBeNull();
});

const broken = `
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(caches.open("broken").then((cache) => cache.put("/index.html", new Response("Broken."))).then(() => self.clients.claim())));
  self.addEventListener("fetch", (event) => event.respondWith(new Response("Broken.", { status: 500, headers: { "content-type": "text/plain" } })));
`;
for (const [name, repair] of [
  ["the script that removes it", (webDir: string) => { execFileSync("pnpm", ["exec", "vite", "build", "-c", "vite.worker.config.ts", "--mode", "remove", "--outDir", webDir], { cwd: "apps/web", stdio: "ignore" }); }],
  ["a sound one", (webDir: string) => cpSync("apps/web/dist/sw.js", join(webDir, "sw.js"))],
] as const) {
  test(`a worker that lets no page through locks nobody out: ${name} takes its place`, async ({ page, site }) => {
    rmSync(join(site.webDir, "sw.js"));
    await signIn(page, site);
    writeFileSync(join(site.webDir, "sw.js"), broken);
    await page.reload();
    await expect.poll(() => page.evaluate("navigator.serviceWorker.controller !== null")).toBe(true);
    await page.goto(site.at);
    await expect(page.getByText("Broken.")).toBeVisible();

    repair(site.webDir);
    site.asked.length = 0;
    await page.goto(site.at);
    // The browser looks for a new worker by itself. Nothing on the broken page could.
    await expect.poll(() => site.asked).toContain("GET /sw.js");
    if (name === "a sound one") await takenOver(page, site.webDir);
    // What the broken one kept goes with it.
    await expect.poll(async () => (await caches(page)).includes("broken"), { timeout: 15_000 }).toBe(false);
    await page.goto(site.at);
    await expect(box(page)).toBeVisible();
    if (name === "a sound one") return ready(page);
    // The browser lets go of it only once no page uses it any more.
    await expect.poll(() => workers(page)).toBe(0);
    expect(await caches(page)).toEqual([]);
  });
}
