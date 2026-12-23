import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, password, test as base } from "./helpers.ts";
import { wideLetters } from "./making.ts";

type Ntfy = { place: string; status: number; received: { topic?: string; title?: string; message?: string }[] };
/** A pretended ntfy server on this computer, which is at a private address. */
const test = base.extend<{ ntfy: Ntfy }>({
  // oxlint-disable-next-line no-empty-pattern
  ntfy: async ({}, use) => {
    const ntfy: Ntfy = { place: "", status: 200, received: [] };
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      ntfy.received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Ntfy["received"][number]);
      response.writeHead(ntfy.status).end("{}");
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    ntfy.place = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    await use(ntfy);
    server.closeAllConnections();
    server.close();
  },
});

const visit = (page: Page, server: TestServer, section = "phone") => page.goto(`http://localhost:${server.port}/#/settings/${section}`);
const devices = (page: Page) => page.getByRole("region", { name: "Where notifications go", exact: true });
const allowed = (page: Page) => page.getByRole("region", { name: "What notifications may use", exact: true });
const row = (page: Page, name: string) => devices(page).getByRole("listitem").filter({ hasText: name });
const dialog = (page: Page) => page.locator("dialog[open]").first();
const asksPassword = (page: Page) => page.getByRole("heading", { name: "Enter your password" });
/** A dialog behind the question can hold fields for secrets of its own. */
const confirmPassword = async (page: Page) => { await page.locator("dialog").filter({ has: asksPassword(page) }).getByLabel("Password", { exact: true }).fill(password); await page.keyboard.press("Enter"); };
async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}
/** A webhook that Ada has already. */
async function withWebhook(server: TestServer, ntfy: Ntfy): Promise<{ ada: TestClient; id: string }> {
  const ada = await client(server);
  const { device } = await ada.confirmed("notices.addDevice", { kind: "webhook", name: "Gotify", url: `http://${ntfy.place}/message`, text: "title", allow: { home: true } });
  return { ada, id: device.id };
}
/** Pictures at each width, light and dark, with nothing cut off. */
async function fits(page: Page, name: string, shown: Locator): Promise<void> {
  await wideLetters(page);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(200);
      const cut = await shown.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return [element, ...element.querySelectorAll("*")].filter((each) => {
          const box = each.getBoundingClientRect();
          return box.width > 1 && (box.left < left - 1 || box.right > right + 1 || (!["INPUT", "SELECT"].includes(each.tagName) && each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0));
        }).map((each) => each.outerHTML.slice(0, 160));
      });
      expect(cut, `${name} at ${width} pixels`).toEqual([]);
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${name} at ${width} pixels`).toBe(true);
      await page.screenshot({ path: `test-results/notice-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test("an administrator adds ntfy at home, sees the topic once, and tests it", async ({ admin: page, server, ntfy }) => {
  await visit(page, server, "general");
  await page.getByRole("link", { name: "Phones and other devices" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Phone and notifications" })).toBeVisible();
  await expect(devices(page)).toContainText("Nothing is added yet.");
  await devices(page).getByRole("button", { name: "Add" }).click();

  // What is not built is not offered as if it were.
  await expect(dialog(page).getByRole("radio", { name: /^This browser/ })).toBeDisabled();
  await expect(dialog(page)).toContainText("This is not available yet.");
  await expect(dialog(page)).not.toContainText(/e-?mail/i);
  await expect(dialog(page).getByRole("radio", { name: /^Nothing/ })).toBeChecked();
  await expect(dialog(page)).toContainText("This also shows on the locked screen.");

  await dialog(page).getByLabel("Name", { exact: true }).fill("Ada's iPhone");
  const address = dialog(page).getByLabel("Address", { exact: true });
  await address.fill("https://ntfy.sh");
  await expect(dialog(page)).toContainText("ntfy.sh is run by its maker. It keeps messages for 12 hours and your address for up to 60 days, and takes 250 messages a day without payment.");
  await expect(dialog(page)).not.toContainText("upstream-base-url");
  await address.fill(`http://${ntfy.place}`);
  await expect(dialog(page)).toContainText(`The ntfy server at ${ntfy.place} reads the text.`);
  await expect(dialog(page)).toContainText("upstream-base-url: https://ntfy.sh");
  const save = dialog(page).getByRole("button", { name: "Add", exact: true });
  const allow = dialog(page).getByRole("checkbox", { name: `Allow this server to send notifications to ${ntfy.place}` });
  const home = dialog(page).getByRole("checkbox", { name: "This is in my home network" });
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await allow.check();
  await expect(dialog(page)).toContainText(`${ntfy.place} is a private address. Tick "This is in my home network" to let the server reach it.`);
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await home.check();
  // A tick holds for the address it was given for.
  await address.fill("https://ntfy.example.org");
  await expect(allow).toHaveCount(0);
  await expect(dialog(page).getByRole("checkbox", { name: "Allow this server to send notifications to ntfy.example.org:443" })).not.toBeChecked();
  await address.fill(`http://${ntfy.place}`);
  await allow.check();
  await home.check();
  await dialog(page).getByRole("radio", { name: /^The title Kitchen plan/ }).check();
  await fits(page, "add", dialog(page));
  await save.click();
  await expect(asksPassword(page)).toBeVisible();
  await confirmPassword(page);

  await expect(dialog(page)).toContainText("Subscribe to this topic in the ntfy app. Whoever knows it can read your notifications.");
  const topic = (await dialog(page).locator("code").last().textContent()) ?? "";
  expect(topic).toMatch(/^[a-z0-9]{24}$/);
  await fits(page, "topic", dialog(page));
  await dialog(page).getByRole("button", { name: "I have it" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(row(page, "Ada's iPhone")).toContainText(ntfy.place);
  await expect(row(page, "Ada's iPhone")).toContainText("Says: the title");
  await expect(row(page, "Ada's iPhone")).toContainText("nothing sent yet");
  await expect(allowed(page).getByRole("listitem")).toContainText(ntfy.place);
  await expect(allowed(page).getByRole("checkbox", { name: `${ntfy.place}: This is in my home network` })).toBeChecked();
  await row(page, "Ada's iPhone").getByRole("button", { name: "Change" }).click();
  await expect(dialog(page)).toBeVisible();
  expect(await page.content()).not.toContain(topic);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  await expect(row(page, "Ada's iPhone")).toBeVisible();
  expect(await page.content()).not.toContain(topic);

  const press = () => row(page, "Ada's iPhone").getByRole("button", { name: "Test" }).click();
  await press();
  await expect(row(page, "Ada's iPhone").getByRole("status")).toContainText("Sent. If nothing appears within a minute, look at the settings for notifications on the device.");
  expect(ntfy.received).toEqual([expect.objectContaining({ topic, title: "NewHarness", message: "This is a test." })]);
  await expect(row(page, "Ada's iPhone")).toContainText("last sent");
  ntfy.status = 401;
  await press();
  await expect(row(page, "Ada's iPhone").getByRole("status")).toHaveText(`It did not work: the server at ${ntfy.place} answered 401.`);
  await expect(row(page, "Ada's iPhone")).not.toContainText("Sent.");
  await fits(page, "screen", page.locator(".settings-pane"));
  // The longest name in the menu is not cut short either, with letters as wide as they get.
  expect(await page.getByRole("navigation", { name: "Settings" }).locator(".row-title").evaluateAll((all) => all.filter((each) => each.scrollWidth > each.clientWidth).map((each) => each.textContent))).toEqual([]);
});

test("a device is changed and removed, and only saying more needs the password", async ({ admin: page, server, ntfy }) => {
  const { ada, id } = await withWebhook(server, ntfy);
  const now = async () => (await ada.call("notices.devices", {})).devices[0];
  await visit(page, server);
  const change = row(page, "Gotify").getByRole("button", { name: "Change" });
  await change.click();
  const kinds = dialog(page).getByRole("group", { name: "What it tells you" });
  // Only what this version tells.
  await expect(kinds.getByRole("checkbox")).toHaveCount(6);
  await expect(kinds.getByRole("checkbox", { name: "News of your research" })).toBeChecked();
  await kinds.getByRole("checkbox", { name: "A reply is ready" }).uncheck();
  await dialog(page).getByRole("radio", { name: /^Nothing/ }).check();
  await dialog(page).getByRole("checkbox", { name: "Quiet hours" }).check();
  await dialog(page).getByLabel("From", { exact: true }).fill("22:00");
  await dialog(page).getByLabel("To", { exact: true }).fill("22:00");
  await expect(dialog(page)).toContainText("Choose two different times.");
  await dialog(page).getByLabel("To", { exact: true }).fill("07:00");
  await dialog(page).getByLabel("Time zone").selectOption("Europe/Berlin");
  await fits(page, "change", dialog(page));
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(row(page, "Gotify")).toContainText("Says: nothing");
  await expect(row(page, "Gotify")).toContainText("Quiet: 22:00 to 07:00");
  // What this version does not tell stays as it was.
  expect(await now()).toMatchObject({ id, text: "nothing", kinds: ["question", "approval", "job", "schedule", "research", "pull", "server"], quiet: { from: "22:00", to: "07:00", timeZone: "Europe/Berlin" } });

  await change.click();
  await dialog(page).getByRole("radio", { name: /^The title and the beginning/ }).check();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(asksPassword(page)).toBeVisible();
  await confirmPassword(page);
  await expect(row(page, "Gotify")).toContainText("Says: the title and the beginning");

  await row(page, "Gotify").getByRole("button", { name: "Remove" }).click();
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(row(page, "Gotify")).toHaveCount(0);
  await expect(devices(page).getByRole("button", { name: "Add" })).toBeFocused();
  expect(await now()).toBeUndefined();
});

test("a device says why nothing is sent: offline mode, or a pause", async ({ admin: page, server, ntfy }) => {
  const { ada, id } = await withWebhook(server, ntfy);
  ntfy.status = 500;
  for (let i = 0; i < 5; i++) await ada.call("notices.test", { id });
  await visit(page, server);
  await expect(row(page, "Gotify")).toContainText(`the server at ${ntfy.place} answered 500.`);
  await expect(row(page, "Gotify")).toContainText("Nothing is sent here until a test works.");
  await ada.confirmed("server.updateSettings", { offline: true });
  await expect(row(page, "Gotify")).toContainText("Offline mode is on.");
  await expect(row(page, "Gotify")).not.toContainText("answered 500");
  await ada.confirmed("server.updateSettings", { offline: false });
  ntfy.status = 200;
  await row(page, "Gotify").getByRole("button", { name: "Test" }).click();
  await expect(row(page, "Gotify")).toContainText("Sent.");
  await expect(row(page, "Gotify")).not.toContainText("Paused");
});

test("the administrator lists hosts, each for notifications alone", async ({ admin: page, server }) => {
  const ada = await client(server);
  const hosts = async () => (await ada.call("notices.server", {})).hosts;
  const { allowedPrivate } = await ada.call("server.settings", {});
  await visit(page, server);
  const push = allowed(page).getByRole("switch", { name: "Push services of browser makers" });
  await expect(push).toHaveAttribute("aria-checked", "false");
  await expect(push).toHaveAttribute("aria-disabled", "true");
  const field = allowed(page).getByLabel("Host or address, with its port");
  const add = allowed(page).getByRole("button", { name: "Allow", exact: true });
  await field.fill("192.168.1.20:8090");
  await add.click();
  await confirmPassword(page);
  await expect(allowed(page)).toContainText('192.168.1.20:8090 is a private address. Tick "This is in my home network" to let the server reach it.');
  await allowed(page).getByRole("checkbox", { name: "This is in my home network", exact: true }).check();
  await add.click();
  await confirmPassword(page);
  await expect(allowed(page).getByRole("listitem")).toHaveCount(1);
  await expect(field).toHaveValue("");
  await field.fill("ntfy.sh");
  await add.click();
  await confirmPassword(page);
  await expect(allowed(page).getByRole("listitem")).toHaveCount(2);
  expect(await hosts()).toEqual([{ host: "192.168.1.20:8090", home: true }, { host: "ntfy.sh:443", home: false }]);
  expect((await ada.call("server.settings", {})).allowedPrivate).toEqual(allowedPrivate);
  await allowed(page).getByRole("checkbox", { name: "ntfy.sh:443: This is in my home network" }).click();
  await confirmPassword(page);
  await expect(allowed(page).getByRole("checkbox", { name: "ntfy.sh:443: This is in my home network" })).toBeChecked();
  await allowed(page).getByRole("button", { name: "Remove 192.168.1.20:8090" }).click();
  await dialog(page).getByRole("button", { name: "Remove", exact: true }).click();
  await confirmPassword(page);
  await expect(allowed(page).getByRole("listitem")).toHaveCount(1);
  expect(await hosts()).toEqual([{ host: "ntfy.sh:443", home: true }]);

  // A full list says so before anybody enters a password.
  await ada.confirmed("notices.setServer", { push: false, hosts: Array.from({ length: 20 }, (_, index) => ({ host: `h${index}.example.org`, home: false })) });
  await page.reload();
  await expect(allowed(page).getByRole("listitem")).toHaveCount(20);
  await field.fill("one-more.example.org");
  await expect(add).toHaveAttribute("aria-disabled", "true");
  await expect(allowed(page)).toContainText("20 hosts is the most. Remove one first.");
});

test("a member sees only their own devices, and is told whom to ask", async ({ admin: page, server, browser, ntfy }) => {
  const { ada } = await withWebhook(server, ntfy);
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password });
  const context = await browser.newContext();
  const [name, value] = bob.cookie.split(/=(.*)/s) as [string, string];
  await context.addCookies([{ name, value, domain: "localhost", path: "/" }]);
  const his = await context.newPage();
  await visit(his, server);
  await expect(devices(his)).toContainText("Nothing is added yet.");
  await expect(allowed(his)).toHaveCount(0);
  await expect(his.getByText("What notifications may use")).toHaveCount(0);
  await devices(his).getByRole("button", { name: "Add" }).click();
  await dialog(his).getByRole("radio", { name: /^Webhook/ }).check();
  await dialog(his).getByLabel("Name", { exact: true }).fill("Bob's program");
  await dialog(his).getByLabel("Address", { exact: true }).fill("http://192.168.1.20:8090/hook");
  await expect(dialog(his)).toContainText("Whoever runs 192.168.1.20:8090 reads the text.");
  await expect(dialog(his).getByRole("checkbox")).toHaveCount(0);
  await dialog(his).getByRole("button", { name: "Add", exact: true }).click();
  await confirmPassword(his);
  await expect(dialog(his)).toContainText("192.168.1.20:8090 is not on the administrator's list for notifications. Ask them to add it.");
  await fits(his, "member", dialog(his));
  await context.close();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});
