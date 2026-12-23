import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, connect, createServer as createPlainServer, type Socket } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:tls";
import type { Locator, Page } from "@playwright/test";
import { readAddress, writeAddress } from "../../packages/core/src/address/store.ts";
import type { FeatureModule } from "../../packages/core/src/feature.ts";
import { featureModules } from "../../packages/core/src/features.ts";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, confirmPassword, expect, password, test as base } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

/** The check starts a real worker for a moment, because only that shows whether a certificate is trusted. */
const test = base.extend({ serviceWorkers: "allow" });

const front = "https://nas.example.ts.net";
const part = (page: Page, name: string | RegExp) => page.getByRole("region", { name });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const db = (server: TestServer) => server.core.services.db;
/** The names in these tests must not be asked of a real name server. */
const withoutLookup = (server: TestServer, found: string[] = ["192.168.1.20"]) => { server.core.services.network.lookup = async () => found; };
const open = async (page: Page, server: TestServer) => {
  await page.goto(`http://localhost:${server.port}/#/settings/address`);
  await expect(part(page, /^What works at /)).toBeVisible();
};
const confirm = async (page: Page) => {
  const asks = page.getByRole("heading", { name: "Enter your password" });
  await expect(asks).toBeVisible();
  await confirmPassword(page);
  await expect(asks).toBeHidden();
};
/** Passes everything on as it is. */
function through(socket: Socket, port: number): void {
  const inner = connect(port, "127.0.0.1");
  for (const each of [socket, inner]) each.on("error", () => { socket.destroy(); inner.destroy(); });
  socket.pipe(inner).pipe(socket);
}
async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}
/** A link for a new check, as it would look at the server's own address, which this computer counts as safe. */
async function linkHere(server: TestServer, ada: TestClient): Promise<string> {
  if (!readAddress(db(server)).proposed) await ada.confirmed("address.propose", { way: "front", url: front });
  const { link } = await ada.confirmed("address.startCheck", {});
  return link.replace(front, `http://localhost:${server.port}`);
}
/** Goes from the page to the link by way of the proxy. */
async function propose(page: Page, address: string): Promise<string> {
  await page.getByRole("radio", { name: "A private network, such as Tailscale" }).check();
  await button(page, "Continue").click();
  await page.getByLabel("Address with https", { exact: true }).fill(address);
  await button(page, "Try this address").click();
  await confirm(page);
  await button(page, "Make a link").click();
  await confirm(page);
  return await part(page, "Check the new address").locator("code").innerText();
}

test("a proxy in front goes from the entered address to a link for the phone", async ({ admin: page, server }) => {
  withoutLookup(server);
  await open(page, server);
  // What this version cannot do is shown, but nobody can choose it.
  for (const name of ["A name and a certificate, made by this server", "A certificate authority of your own"]) {
    const way = page.getByRole("radio", { name });
    await expect(way).toBeDisabled();
    await expect(page.locator("label").filter({ has: way })).toContainText("This version cannot do this yet.");
  }
  await expect(page.getByText("Never forward its port.")).toBeVisible();
  await expect(button(page, "Continue")).toHaveAttribute("aria-description", "Choose a way first.");

  // Who learns what is said before anything is entered.
  await page.getByRole("radio", { name: "The proxy of your NAS" }).check();
  await expect(page.getByText("The maker of the NAS: the name and your public address.")).toBeVisible();
  await button(page, "Continue").click();
  await expect(page.getByText(`to http, localhost and port ${server.port}.`)).toBeVisible();
  await button(page, "Back").click();
  await page.getByRole("radio", { name: "A private network, such as Tailscale" }).check();
  await expect(page.getByText("Its operator: your devices and their names.")).toBeVisible();
  await button(page, "Continue").click();
  await expect(page.getByText(`tailscale serve --bg --https=443 http://127.0.0.1:${server.port}`)).toBeVisible();

  const field = page.getByLabel("Address with https", { exact: true });
  await field.fill(`${front}/chat`);
  await button(page, "Try this address").click();
  await confirm(page);
  await expect(part(page, "A private network, such as Tailscale").getByRole("alert")).toContainText("Enter the address of the proxy with https:// and a name, and nothing after it");
  await field.fill("nas.example.ts.net");
  await button(page, "Try this address").click();
  await confirm(page);
  const check = part(page, "Check the new address");
  await expect(check).toContainText(`${front} is being tried for a day.`);
  await expect(button(page, "Use this address")).toHaveCount(0);

  await button(page, "Make a link").click();
  await confirm(page);
  await expect(check.locator("code")).toHaveText(/\/#\/address-check\/[\w-]{32}$/);
  expect(new URL(await check.locator("code").innerText()).origin).toBe(front);
  await expect(check.getByRole("img", { name: "The link as a QR code" })).toBeVisible();
  await expect(check).toContainText("This server finds the name");

  await button(page, "Give up").click();
  await confirm(page);
  await expect(part(page, "Get a safe address")).toBeVisible();
  expect(readAddress(db(server)).proposed).toBeNull();
});

test("the page of the check needs no sign-in, and its link works once", async ({ admin, server, browser }) => {
  withoutLookup(server);
  const link = await linkHere(server, await client(server));
  await expect(box(admin)).toBeVisible();
  const context = await browser.newContext({ serviceWorkers: "allow" });
  const phone = await context.newPage();
  const reports: unknown[] = [];
  phone.on("request", (request) => { if (request.url().endsWith("/api/address-check")) reports.push(request.postDataJSON()); });
  await phone.goto(link);
  await expect(phone.getByText("This address works.")).toBeVisible();
  await expect(phone.locator("input[type=password]")).toHaveCount(0);
  expect(reports).toMatchObject([{ step: "start" }, { step: "report", secure: true, socket: true, worker: true }]);
  // Nothing of the check stays in the browser.
  expect(await phone.evaluate("navigator.serviceWorker.getRegistrations().then((all) => all.map((each) => new URL(each.scope).pathname))")).not.toContain("/address-check/");

  await phone.reload();
  await expect(phone.getByText("This link has ended. Make a new one on the Address page.")).toBeVisible();
  await button(phone, "Try again").click();
  await expect(phone.getByText("This link has ended.")).toBeVisible();
  await context.close();
});

test("a proxy that loses the cookie, and one without WebSocket, are named by what fails", async ({ page, browser }) => {
  let loses = true;
  const proxy: FeatureModule = { name: "proxy", create: () => ({ routes: [async (request) => { if (loses) delete request.headers.cookie; return false; }] }) };
  const server = await startTestServer({ features: [proxy, ...featureModules] });
  try {
    withoutLookup(server);
    const ada = await server.administrator();
    await page.goto(await linkHere(server, ada));
    await expect(page.getByText("This address does not work yet.")).toBeVisible();
    await expect(page.locator(".notice-error")).toHaveCount(1);
    await expect(page.locator(".notice-error")).toContainText("The browser did not send back the cookie it was given");

    loses = false;
    const context = await browser.newContext({ serviceWorkers: "allow" });
    const other = await context.newPage();
    await other.routeWebSocket(/\/api\/address-check\?/, (socket) => socket.close());
    await other.goto(await linkHere(server, ada));
    await expect(other.locator(".notice-error")).toHaveText(["The page loads, but live updates do not. Switch on WebSocket in the proxy."]);
    await context.close();
    ada.close();
  } finally { await server.stop(); }
});

test("an address behind a real proxy is checked on the phone, used, and removed again", async ({ admin: page, server, playwright, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told where a name leads.");
  withoutLookup(server, []);
  const folder = mkdtempSync(join(tmpdir(), "nh-proxy-"));
  const [key, cert] = [join(folder, "key"), join(folder, "pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=nas", "-addext", "subjectAltName=DNS:nas.example", "-keyout", key, "-out", cert], { stdio: "ignore" });
  // It takes the encryption away and passes everything else on as it is.
  const proxy = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => through(socket, server.port));
  rmSync(folder, { recursive: true, force: true });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const url = `https://nas.example:${(proxy.address() as AddressInfo).port}`;
  const leads = "--host-resolver-rules=MAP nas.example 127.0.0.1";
  const browsers = await Promise.all([[leads], [leads, "--ignore-certificate-errors"]].map((args) => playwright.chromium.launch({ args })));
  try {
    await open(page, server);
    const first = await propose(page, url);
    // The person waves the warning away, as one can for a page. That is not trust.
    const careless = await (await browsers[0]!.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "allow" })).newPage();
    await careless.goto(first);
    await expect(careless.locator(".notice-error")).toHaveCount(1);
    await expect(careless.locator(".notice-error")).toContainText("The phone does not trust this certificate yet.");
    const check = part(page, "Check the new address");
    await expect(check).toContainText("This address cannot be used yet.");
    await expect(check.getByRole("listitem").filter({ hasText: "The device trusts the certificate" })).toContainText("Fails");
    await expect(button(page, "Use this address")).toHaveCount(0);

    await button(page, "Make a new link").click();
    await confirm(page);
    await expect(check.locator("code")).not.toHaveText(first);
    await expect(check).not.toContainText("This address cannot be used yet.");
    const phone = await (await browsers[1]!.newContext({ serviceWorkers: "allow" })).newPage();
    await phone.goto(await check.locator("code").innerText());
    await expect(phone.getByText("This address works.")).toBeVisible();
    await expect(check).toContainText("You sign in once more at the new address.");
    // That the server does not find the name itself is said, and stops nothing.
    await expect(check).toContainText("Your router may hide names that point into your home.");
    await expect(check.getByRole("checkbox")).toHaveCount(0);
    await button(page, "Use this address").click();
    await confirm(page);

    const used = part(page, "Address in use");
    await expect(used.getByRole("link", { name: url })).toBeVisible();
    await expect(used.getByRole("switch", { name: "Also answer without encryption" })).toHaveAttribute("aria-disabled", "true");
    await expect(used).toContainText("The proxy needs this. Close the port at the machine instead.");
    await phone.goto(`${url}/#/settings/address`);
    await phone.getByLabel(/^username/i).fill("ada");
    await phone.locator("input[type=password]").fill(password);
    await phone.keyboard.press("Enter");
    await expect(part(phone, `What works at ${url}`)).toContainText("The connection is encrypted.");

    await used.getByRole("button", { name: "Remove" }).click();
    await page.locator("dialog[open]").getByRole("button", { name: "Remove" }).click();
    await confirm(page);
    await expect(used).toHaveCount(0);
    await expect.poll(() => readAddress(db(server)).current).toBeNull();
    await expect(part(page, "Get a safe address")).toBeVisible();
  } finally {
    await Promise.all(browsers.map((each) => each.close()));
    proxy.close();
  }
});

test("a proxy with an address of its own is believed only after a tick", async ({ admin: page, server }) => {
  withoutLookup(server);
  await (await client(server)).confirmed("address.propose", { way: "front", url: front });
  const { proposed } = readAddress(db(server));
  writeAddress(db(server), { proposed: { ...proposed!, seenFrom: "192.168.1.7", checks: (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: true, problem: "" })) } });
  await open(page, server);
  const tick = page.getByRole("checkbox", { name: "Believe the proxy at 192.168.1.7 where a request came from" });
  await expect(tick).not.toBeChecked();
  await tick.check();
  await button(page, "Use this address").click();
  await confirm(page);
  await expect(part(page, "Address in use")).toBeVisible();
  expect(readAddress(db(server)).current).toMatchObject({ url: front, proxy: "192.168.1.7" });
});

test("an address set where the server is started is only shown", async ({ page }) => {
  let port = 0;
  const outside = createPlainServer((socket) => through(socket, port));
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));
  const url = `http://localhost:${(outside.address() as AddressInfo).port}`;
  const server = await startTestServer({ env: { NH_PUBLIC_URL: url } });
  port = server.port;
  try {
    await new TestClient(port, url, new URL(url).host).signIn("setup", { code: server.setupCode(), username: "ada", password });
    await page.goto(`${url}/#/settings/address`);
    await page.getByLabel(/^username/i).fill("ada");
    await page.locator("input[type=password]").fill(password);
    await page.keyboard.press("Enter");
    await expect(part(page, `What works at ${url}`)).toBeVisible();
    await expect(page.getByText("This address is set where the container is started.")).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expect(button(page, "Continue")).toHaveCount(0);
  } finally {
    await server.stop();
    outside.close();
  }
});

test("a member has no such page", async ({ admin, server, browser }) => {
  const { code } = await (await client(server)).confirmed("users.invite", { role: "member" });
  await new TestClient(server.port).signIn("invitation", { code, username: "bob", password });
  await expect(box(admin)).toBeVisible();
  const context = await browser.newContext();
  const bob = await context.newPage();
  await bob.goto(`http://localhost:${server.port}/#/settings/address`);
  await bob.getByLabel(/^username/i).fill("bob");
  await bob.locator("input[type=password]").fill(password);
  await bob.keyboard.press("Enter");
  await expect(bob.getByText("Only the administrator can see this screen.")).toBeVisible();
  await expect(bob.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Address", exact: true })).toHaveCount(0);
  await expect(part(bob, /^What works at /)).toHaveCount(0);
  await context.close();
});

const homeAddress = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;
test("without https the page says what is missing, and everything fits on a phone", async ({ page, browser }) => {
  test.skip(!homeAddress, "this machine has no network");
  const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" } });
  try {
    withoutLookup(server, []);
    const ada = await server.administrator();
    const at = `http://${homeAddress}:${server.port}`;
    await page.goto(`${at}/#/settings/address`);
    await page.getByLabel(/^username/i).fill("ada");
    await page.locator("input[type=password]").fill(password);
    await page.keyboard.press("Enter");
    const works = part(page, `What works at ${at}`);
    await expect(works).toContainText("Needs httpsInstalling on Android");
    await expect(works).not.toContainText("You are at the machine");
    await wideLetters(page);
    await page.getByRole("radio", { name: "The proxy of your NAS" }).check();
    await pictures(page, "ways", page.locator(".settings-body"));
    await button(page, "Continue").click();
    await pictures(page, "proxy", page.locator(".settings-body"));
    await button(page, "Back").click();
    await page.getByRole("radio", { name: "A private network, such as Tailscale" }).check();
    await button(page, "Continue").click();
    await pictures(page, "tailnet", page.locator(".settings-body"));
    await page.getByLabel("Address with https", { exact: true }).fill(front);
    await button(page, "Try this address").click();
    await confirm(page);
    await button(page, "Make a link").click();
    await confirm(page);
    await expect(page.getByRole("img", { name: "The link as a QR code" })).toBeVisible();
    await expect(page.getByText("Your router may hide names")).toBeVisible();
    await pictures(page, "link", page.locator(".settings-body"));

    const { proposed } = readAddress(db(server));
    const checks = (passes: boolean) => (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: passes || id !== "worker", problem: passes || id !== "worker" ? "" : "The phone does not trust this certificate yet. Finish the steps for it first." }));
    for (const passes of [false, true]) {
      writeAddress(db(server), { proposed: { ...proposed!, seenFrom: "192.168.1.7", checks: checks(passes) } });
      await page.reload();
      await expect(page.getByText(passes ? "This address works." : "This address cannot be used yet.")).toBeVisible();
      await wideLetters(page);
      await pictures(page, passes ? "passed" : "failed", page.locator(".settings-body"));
    }
    await button(page, "Use this address").click();
    await confirm(page);
    await expect(part(page, "Address in use")).toContainText(`You are at ${at} now, which goes on working.`);
    await pictures(page, "in-use", page.locator(".settings-body"));

    // The page of the check, at an address that no browser counts as safe.
    await ada.confirmed("address.remove", {});
    await expect.poll(() => readAddress(db(server)).current).toBeNull();
    const phone = await (await browser.newContext()).newPage();
    await phone.goto((await linkHere(server, ada)).replace("localhost", homeAddress!));
    await expect(phone.locator(".notice-error")).toContainText(["The page was opened without encryption"]);
    await wideLetters(phone);
    await pictures(phone, "phone-fails", phone.locator(".gate"));
    await phone.context().close();
    ada.close();
  } finally { await server.stop(); }
});

/** Nothing is cut off at any width, light or dark. */
async function pictures(page: Page, name: string, shown: Locator): Promise<void> {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 1000 });
    await fits(page);
    expect(await shown.evaluate((element) => [element, ...element.querySelectorAll("*")].filter((each) => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0).map((each) => each.outerHTML.slice(0, 100))), `${name} at ${width} pixels`).toEqual([]);
    if (!process.env.NH_SCREENSHOTS || width === 320) continue;
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `test-results/address/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
    }
  }
}
