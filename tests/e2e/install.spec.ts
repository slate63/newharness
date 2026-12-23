import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import type { Locator, Page } from "@playwright/test";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { TestClient } from "../fixtures/client.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { wideLetters } from "./making.ts";

const iPhone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Mobile Safari/537.36";
const onThisPhone = (page: Page) => page.getByRole("region", { name: "On this phone", exact: true });
const others = (page: Page) => page.getByRole("region", { name: "Where notifications go", exact: true });
const visit = async (page: Page, server: TestServer) => {
  await page.goto(`http://localhost:${server.port}/#/settings/phone`);
  await expect(others(page)).toBeVisible();
};

/** Pretends that the browser offers installing, and notes what the page does with the offer. */
const offer = (page: Page, outcome: "accepted" | "dismissed") => page.evaluate((chosen) => {
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: () => { document.documentElement.dataset.asked = "yes"; return Promise.resolve({ outcome: chosen }); }, userChoice: Promise.resolve({ outcome: chosen }),
  });
  dispatchEvent(event);
  return event.defaultPrevented;
}, outcome);

test("the page can be put on a home screen: its manifest and every icon are there", async ({ admin: page, server }) => {
  const at = `http://localhost:${server.port}`;
  expect(await page.locator('link[rel="manifest"]').getAttribute("href")).toBe("/manifest.webmanifest");
  const response = await page.request.get(`${at}/manifest.webmanifest`);
  expect(response.headers()["content-type"]).toBe("application/manifest+json");
  const manifest = await response.json() as { icons: { src: string; sizes: string; type: string; purpose?: string }[] };
  expect(manifest).toMatchObject({ name: "NewHarness", id: "/", start_url: "/", scope: "/", display: "standalone", shortcuts: [{ name: "New chat", url: "/#/new" }] });
  expect(manifest.icons.map(({ sizes, purpose }) => `${sizes} ${purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
  const apple = (await page.locator('link[rel="apple-touch-icon"]').getAttribute("href"))!;
  for (const { src, sizes, type } of [...manifest.icons, { src: apple, sizes: "180x180", type: "image/png" }]) {
    const icon = await page.request.get(at + src);
    expect(icon.headers()["content-type"], src).toBe(type);
    const bytes = await icon.body();
    expect(bytes.subarray(1, 4).toString("latin1"), src).toBe("PNG");
    expect(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, src).toBe(sizes);
  }
  // The browser itself reads the manifest under the page's content policy and finds nothing wrong with it.
  const browser = await page.context().newCDPSession(page);
  const read = await browser.send("Page.getAppManifest");
  expect(read.errors).toEqual([]);
  expect(read.url).toBe(`${at}/manifest.webmanifest`);
  expect(read.data).toBe(readFileSync("apps/web/public/manifest.webmanifest", "utf8"));
});

test("a computer is told nothing about a phone", async ({ admin: page, server }) => {
  await visit(page, server);
  await expect(onThisPhone(page)).toHaveCount(0);
});

test.describe("on an iPhone", () => {
  test.use({ userAgent: iPhone });
  test("the steps for Safari are there, and no button", async ({ admin: page, server }) => {
    await visit(page, server);
    await expect(onThisPhone(page)).toContainText("In Safari, tap Share, then Add to Home Screen. You sign in once more there, because the app on the home screen keeps its own data.");
    await expect(onThisPhone(page).getByRole("button")).toHaveCount(0);
    await pictures(page, "iphone", onThisPhone(page));
  });
  test("the installed app says that it is one", async ({ admin: page, server }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await page.reload();
    await visit(page, server);
    await expect(onThisPhone(page)).toContainText("You are using the installed app.");
    await expect(onThisPhone(page)).not.toContainText("Safari");
  });
});

test.describe("on Android", () => {
  test.use({ userAgent: android });
  test("installing is offered once the browser offers it, and only then", async ({ admin: page, server }) => {
    await visit(page, server);
    const install = onThisPhone(page).getByRole("button", { name: "Install", exact: true });
    await expect(onThisPhone(page)).toContainText("This browser has not offered to install NewHarness.");
    await expect(install).toHaveCount(0);

    expect(await offer(page, "dismissed")).toBe(true);
    await expect(onThisPhone(page)).toContainText("learns the name, the icons and the address of this server when Android installs it.");
    await pictures(page, "android-https", onThisPhone(page));
    await install.click();
    await expect(page.locator("html")).toHaveAttribute("data-asked", "yes");
    // An offer can be used once.
    await expect(install).toHaveCount(0);

    await offer(page, "accepted");
    await install.click();
    await page.evaluate(() => dispatchEvent(new Event("appinstalled")));
    await expect(onThisPhone(page)).toContainText("NewHarness is installed. Open it from the home screen.");
    await expect(install).toHaveCount(0);
  });

  test("an offer that came before the settings were opened is kept", async ({ admin: page }) => {
    await offer(page, "accepted");
    await page.evaluate(() => { location.hash = "#/settings/phone"; });
    await expect(onThisPhone(page).getByRole("button", { name: "Install", exact: true })).toBeVisible();
  });

  const address = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;
  test("without https nothing is promised but a shortcut", async ({ page, browser }) => {
    test.skip(!address, "this machine has no network");
    const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" }, script: () => ({ text: "Hello." }) });
    try {
      const signIn = async (at: Page, name: string) => {
        await at.goto(`http://${address}:${server.port}/`);
        await at.getByLabel(/^username/i).fill(name);
        await at.getByLabel(/^password/i).first().fill(password);
        await at.keyboard.press("Enter");
        await expect(box(at)).toBeVisible();
        await at.goto(`http://${address}:${server.port}/#/settings/phone`);
      };
      const ada = new TestClient(server.port);
      await ada.signIn("setup", { code: server.setupCode(), username: "ada", password });
      await ada.connect();
      await signIn(page, "ada");
      expect(await page.evaluate("window.isSecureContext")).toBe(false);
      const shortcut = "Android installs only from a safe address, one that begins with https://. You can still put a shortcut on the home screen";
      await expect(onThisPhone(page)).toContainText(shortcut);
      await expect(onThisPhone(page)).toContainText("Give this server a safe address");
      await expect(onThisPhone(page)).not.toContainText("Ask your administrator");
      await expect(onThisPhone(page).getByRole("button")).toHaveCount(0);
      await pictures(page, "android-http", onThisPhone(page));
      await onThisPhone(page).getByRole("link", { name: "Give this server a safe address" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Address" })).toBeVisible();

      await ada.confirmed("users.create", { username: "bob", password, role: "member" });
      const context = await browser.newContext({ userAgent: android });
      const bob = await context.newPage();
      await signIn(bob, "bob");
      await expect(onThisPhone(bob)).toContainText(shortcut);
      await expect(onThisPhone(bob)).toContainText("Ask your administrator for a safe address.");
      await expect(onThisPhone(bob)).not.toContainText("Give this server");
      await context.close();
    } finally { await server.stop(); }
  });
});

test("nothing lies under the bars of a phone", async ({ admin: page, server, script }) => {
  script((request) => request.messages.at(-1)?.role === "tool" ? { text: "Hello." } : { calls: [{ name: "panel", args: { action: "create", title: "Notes", type: "markdown", content: "# From the panel" } }] });
  const size = { width: 390, height: 700 };
  const bars = { top: 40, bottom: 34, left: 20, right: 24 };
  await page.setViewportSize(size);
  const browser = await page.context().newCDPSession(page);
  const withBars = (on: boolean) => browser.send("Emulation.setSafeAreaInsetsOverride", { insets: on ? bars : {} });
  const place = async (shown: Locator) => (await shown.boundingBox())!;
  // Tried again until it holds, because the menu slides in.
  const isFree = (shown: Locator) => expect(async () => {
    const { x, y, width, height } = await place(shown);
    expect(y).toBeGreaterThanOrEqual(bars.top);
    expect(x).toBeGreaterThanOrEqual(bars.left);
    expect(y + height).toBeLessThanOrEqual(size.height - bars.bottom);
    expect(x + width).toBeLessThanOrEqual(size.width - bars.right);
  }).toPass({ timeout: 5000 });

  await send(page, "hi");
  await page.getByRole("button", { name: /^Notes/ }).click();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "From the panel" })).toBeVisible();
  await withBars(true);
  await isFree(page.locator("iframe"));
  await isFree(panel.getByRole("button", { name: "Close the side panel" }));
  await picture(page, "bars-panel");
  await panel.getByRole("button", { name: "Close the side panel" }).click();

  const composer = page.locator(".composer");
  await withBars(false);
  const before = await place(composer);
  await withBars(true);
  await expect.poll(async () => { const now = await place(composer); return before.y + before.height - now.y - now.height; }).toBe(34);
  await isFree(composer);
  // The link for keyboards stays out of sight until it has the focus.
  const skip = await place(page.locator(".skip"));
  expect(skip.y + skip.height).toBeLessThanOrEqual(0);
  await isFree(page.getByRole("heading", { level: 1 }).first());
  await picture(page, "bars-chat");

  await page.getByRole("button", { name: "Open the menu" }).click();
  await isFree(page.locator(".sidebar-head"));
  await isFree(page.locator(".sidebar-foot"));
  await picture(page, "bars-drawer");

  await visit(page, server);
  await others(page).getByRole("button", { name: "Add" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await isFree(dialog);
  await picture(page, "bars-dialog");
});

test("pulling down at the top of a list does not load the page again", async ({ admin: page }) => {
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)).toBe("none");
});

const picture = async (page: Page, name: string) => { if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/install/${name}.png`, animations: "disabled" }); };
/** Nothing is cut off at any width, light or dark. */
async function pictures(page: Page, name: string, shown: Locator): Promise<void> {
  await wideLetters(page);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await shown.evaluate((element) => [element, ...element.querySelectorAll("*")].filter((each) => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0).length), `${name} at ${width} pixels`).toBe(0);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await picture(page, `${name}-${width}-${colorScheme}`);
    }
  }
}
