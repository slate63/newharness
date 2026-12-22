import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { FakeAnswer, FakeWeb } from "../fixtures/fake-web.ts";
import type { TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, testWithWeb as test } from "./helpers.ts";

const own = "http://192.168.1.30:8888";
const found = (count: number): FakeAnswer => ({ headers: { "content-type": "application/json" }, body: JSON.stringify({ results: Array.from({ length: count }, (_, i) => ({ url: `https://example.org/${i}`, title: `Page ${i}`, content: "Words" })) }) });
const searches = (web: FakeWeb) => web.requests.filter((request) => request.path.startsWith("/search"));
const part = (page: Page) => page.getByRole("region", { name: "The web", exact: true });
const level = (page: Page, name: string) => part(page).getByRole("radio", { name: new RegExp(`^${name}`) });
const service = (page: Page, name: string) => part(page).getByRole("radio", { name, exact: true });
const button = (page: Page, name: string) => part(page).getByRole("button", { name, exact: true });
const asksPassword = (page: Page) => page.getByRole("heading", { name: "Enter your password" });
const open = async (page: Page, server: TestServer) => { await page.goto(`http://localhost:${server.port}/#/settings/server`); await expect(level(page, "Off")).toBeVisible(); };
const confirm = async (page: Page) => { await expect(asksPassword(page)).toBeVisible(); await confirmPassword(page); await expect(asksPassword(page)).toBeHidden(); };
async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}

test("a search server at home needs a tick, then the password, and shows how many results came", async ({ admin: page, server, web }) => {
  web.site("192.168.1.30", () => found(7), ["192.168.1.30"]);
  await open(page, server);
  await expect(level(page, "Off")).toBeChecked();
  await level(page, "Search too").check();
  await expect(part(page)).toContainText("Choose a service.");
  await service(page, "SearXNG").check();
  await expect(part(page)).toContainText("A search server of your own, in a container beside this one.");
  await part(page).getByLabel("Address", { exact: true }).fill(own);
  await expect(part(page)).toContainText("192.168.1.30 is a private address.");
  await expect(part(page)).toContainText('Tick "Allow this private address" first.');
  await button(page, "Save and test").click({ force: true });
  await expect(asksPassword(page)).toBeHidden();
  expect(web.requests).toEqual([]);
  await part(page).getByLabel("Allow this private address").check();
  // A tick is for the address it was given for.
  await part(page).getByLabel("Address", { exact: true }).fill(`${own}/`);
  await expect(part(page).getByLabel("Allow this private address")).not.toBeChecked();
  await part(page).getByLabel("Allow this private address").check();
  await button(page, "Save and test").click();
  await confirm(page);
  await expect(part(page)).toContainText(/7 results in \d+([.,]\d)? s/);
  await expect(part(page)).toContainText("1 of 1,000 searches this month");
  await expect(part(page).getByLabel("Address", { exact: true })).toHaveValue(own);
  expect(searches(web)).toHaveLength(1);
  // The list of private addresses on the same screen knows it too, so that saving that list does not take it out again.
  await expect(page.getByRole("textbox", { name: "Allowed private addresses" })).toHaveValue(/192\.168\.1\.30:8888/);
  // With nothing to save it only tests, which needs no password.
  await button(page, "Test").click();
  await expect(part(page)).toContainText("2 of 1,000 searches this month");
  await page.reload();
  await expect(service(page, "SearXNG")).toBeChecked();
});

test("a search server that gives no JSON is told apart, and stays saved", async ({ admin: page, server, web }) => {
  web.site("search.home", () => ({ status: 403 }), ["192.168.1.30"]);
  await open(page, server);
  await level(page, "Search too").check();
  await service(page, "SearXNG").check();
  await part(page).getByLabel("Address", { exact: true }).fill("http://search.home");
  await part(page).getByLabel("Allow this private address").check();
  await button(page, "Save and test").click();
  await confirm(page);
  await expect(part(page)).toContainText("This SearXNG does not give JSON.");
  await expect(button(page, "Test")).toBeVisible();
  expect(await (await client(server)).call("web.settings", {})).toMatchObject({ provider: "searxng", address: "http://search.home" });
});

test("a saved key stays unless another is typed, and never comes back to the page", async ({ admin: page, server, web }) => {
  const ada = await client(server);
  await ada.confirmed("web.saveSettings", { provider: "brave", key: "zanzibar-1" });
  await open(page, server);
  const key = part(page).getByLabel("Key", { exact: true });
  await expect(key).toHaveValue("");
  await expect(key).toHaveAttribute("placeholder", "saved, type to replace");
  await part(page).getByLabel("Never open these sites").fill("Example.org\nnews.example.com");
  await button(page, "Save and test").click();
  await confirm(page);
  // The pretended web has no such site, so nothing was found and nobody real was asked.
  await expect(part(page)).toContainText("api.search.brave.com cannot be reached.");
  await expect(part(page).getByLabel("Never open these sites")).toHaveValue("example.org\nnews.example.com");
  const stored = () => server.core.services.secrets.get("server", "web-search");
  expect(stored()).toBe("zanzibar-1");
  await key.fill("zanzibar-2");
  await button(page, "Save and test").click();
  await confirm(page);
  await expect.poll(stored).toBe("zanzibar-2");
  await expect(key).toHaveValue("");
  // Another service does not get it, and the page says so first.
  await service(page, "Wikipedia").check();
  await expect(part(page)).toContainText("The saved key is removed when you save.");
  // Also when a new one was typed that the chosen level has no use for.
  await service(page, "Brave Search").check();
  await key.fill("zanzibar-3");
  await expect(part(page)).not.toContainText("The saved key is removed when you save.");
  await level(page, "Open pages people name").check();
  await expect(key).toBeHidden();
  await expect(part(page)).toContainText("The saved key is removed when you save.");
  await button(page, "Save").click();
  await confirm(page);
  await expect(button(page, "Save")).toHaveAttribute("aria-disabled", "true");
  expect(stored()).toBeUndefined();
  expect(await ada.call("web.settings", {})).toMatchObject({ pages: true, provider: "none", blockedSites: ["example.org", "news.example.com"] });
  expect(web.requests).toEqual([]);
});

test("each service says what it learns before anything is saved, and all of it works with the keyboard", async ({ admin: page, server }) => {
  await open(page, server);
  await level(page, "Off").focus();
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Open pages people name")).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(level(page, "Search too")).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  const cards = [["Brave Search", "go to Brave, which says it keeps them for up to 90 days"], ["Tavily", "which may keep them and train its models with them"], ["SearXNG", "and they see its address"], ["Wikipedia", "Finds only articles of Wikipedia."]] as const;
  for (const [name, words] of cards) {
    await expect(service(page, name)).toBeChecked();
    await expect(service(page, name)).toBeFocused();
    await expect(part(page)).toContainText(words);
    if (name !== "Wikipedia") await page.keyboard.press("ArrowRight");
  }
  await part(page).getByLabel("Searches each month").fill("5");
  await expect(part(page)).toContainText("Enter a whole number from 10 to 1,000,000.");
  await button(page, "Cancel").click();
  await expect(level(page, "Off")).toBeChecked();
  expect(await (await client(server)).call("web.settings", {})).toMatchObject({ pages: false, provider: "none" });
});

test("offline mode is said where the web is set up, and a change made elsewhere is shown", async ({ admin: page, server }) => {
  await open(page, server);
  const ada = await client(server);
  await ada.confirmed("web.saveSettings", { provider: "wikipedia" });
  await expect(service(page, "Wikipedia")).toBeChecked();
  await expect(part(page)).not.toContainText("offline mode");
  await ada.confirmed("server.updateSettings", { offline: true });
  await expect(part(page)).toContainText("The server's offline mode is on, so none of this works now.");
  await button(page, "Test").click();
  await expect(part(page)).toContainText("The server's offline mode is on.");
});

test("a member does not see the settings of the web", async ({ admin: page, server, browser }) => {
  const { code } = await (await client(server)).confirmed("users.invite", { role: "member" });
  await new TestClient(server.port).signIn("invitation", { code, username: "bob", password });
  const context = await browser.newContext();
  const his = await context.newPage();
  await his.goto(`http://localhost:${server.port}/#/settings/server`);
  await his.getByLabel(/^username/i).fill("bob");
  await his.locator("input[type=password]").fill(password);
  await his.keyboard.press("Enter");
  await expect(his.getByText("Only the administrator can see this screen.")).toBeVisible();
  await expect(part(his)).toHaveCount(0);
  await context.close();
  await open(page, server);
  await expect(part(page)).toBeVisible();
});

test("nothing is cut off on a phone or a wide window, in light and dark", async ({ admin: page, server }) => {
  await (await client(server)).confirmed("web.saveSettings", { provider: "brave", key: "zanzibar", country: "de", language: "de" });
  await open(page, server);
  for (const name of ["Brave Search", "SearXNG"]) {
    await service(page, name).check();
    if (name === "SearXNG") await part(page).getByLabel("Address", { exact: true }).fill(own);
    for (const colorScheme of ["light", "dark"] as const) {
      for (const width of [390, 1280]) {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height: 1400 });
        await page.waitForTimeout(400);
        await part(page).evaluate((element) => element.scrollIntoView());
        const cut = await part(page).evaluate((element) => {
          const { left, right } = element.getBoundingClientRect();
          return [element, ...element.querySelectorAll("*")].filter((each) => {
            const box = each.getBoundingClientRect();
            return box.width > 0 && (box.left < left - 1 || box.right > right + 1 || (each.tagName !== "INPUT" && each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0));
          }).map((each) => each.outerHTML.slice(0, 120));
        });
        expect(cut, `${name} at ${width} pixels`).toEqual([]);
        await page.screenshot({ path: `test-results/web-settings-${name.split(" ")[0]}-${width}-${colorScheme}.png` });
      }
    }
  }
});
