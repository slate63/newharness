import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { Script } from "../fixtures/fake-model.ts";
import type { FakeAnswer, FakeWeb } from "../fixtures/fake-web.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, testWithWeb as test } from "./helpers.ts";

const text = "The harbour ferry sails every hour from the old pier. ".repeat(12);
const html = (title: string, body = ""): FakeAnswer => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${text}</p>${body}</article></body></html>` });
const scripts: FakeAnswer = { headers: { "content-type": "text/html" }, body: "<html><head><title>Shop</title></head><body><script>draw()</script></body></html>" };
const site = (web: FakeWeb, host: string, pages: Record<string, FakeAnswer>) => web.site(host, (path) => pages[path] ?? { status: 404 });
const opened = (web: FakeWeb) => web.requests.filter(({ host, path }) => host !== "search.home" && path !== "/robots.txt").map(({ host, path }) => host + path);

const globe = (page: Page) => page.getByRole("button", { name: "Use the web", exact: true });
const explanation = (page: Page) => page.getByRole("dialog", { name: "Use the web here" });
const card = (page: Page) => page.getByRole("group", { name: "The assistant needs your permission" });
const replied = (page: Page, said: string) => expect(page.getByRole("article").getByText(said, { exact: true })).toBeVisible();
const home = async (page: Page, server: TestServer) => { await page.goto(`http://localhost:${server.port}/`); await page.reload(); await expect(box(page)).toBeVisible(); };

async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}
/** Searching is on, with a search service that finds these addresses. */
async function searching(server: TestServer, web: FakeWeb, ...addresses: string[]): Promise<TestClient> {
  web.site("search.home", () => ({ headers: { "content-type": "application/json" }, body: JSON.stringify({ results: addresses.map((url) => ({ url, title: "Ferry times", content: "Ferry times" })) }) }), ["192.168.1.30"]);
  const ada = await client(server);
  await ada.confirmed("web.saveSettings", { provider: "searxng", address: "http://search.home", allowPrivate: true });
  return ada;
}
const explained = (ada: TestClient) => ada.call("settings.update", { web: { inNewChats: false, askBeforeResearch: true } });
/** Makes one of these calls for each message, in turn, and then says "Done 1.", "Done 2." and so on. */
const inTurn = (...calls: { name: string; args: unknown }[]): Script => ({ messages }) => {
  const made = messages.filter(({ role }) => role === "tool").length, next = calls[made];
  return messages.at(-1)?.role === "tool" || !next ? { text: `Done ${made}.` } : { calls: [next] };
};
/** Whatever sticks out of its box, or is wider than it. */
const cutOff = (part: Locator) => part.evaluate((element) => {
  const { left, right } = element.getBoundingClientRect();
  return [element, ...element.querySelectorAll("*")].filter((each) => { const { width, left: from, right: to } = each.getBoundingClientRect(); return width > 0 && (from < left - 1 || to > right + 1); }).map((each) => each.outerHTML.slice(0, 120));
});
async function pictures(page: Page, name: string, part: Locator): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(300);
      expect(await cutOff(part), `${name} at ${width} pixels`).toEqual([]);
      await page.screenshot({ path: `test-results/web-chat-${name}-${width}-${colorScheme}.png` });
    }
  }
}

test("the first press explains what leaves, Cancel changes nothing, and afterwards the globe switches at once", async ({ admin: page, server, web }) => {
  await expect(globe(page)).toHaveCount(0);
  const ada = await searching(server, web);
  const settings = async () => (await ada.call("settings.get", {})).web.inNewChats;
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  await globe(page).click();
  await expect(explanation(page)).toContainText("Search words go to SearXNG at search.home, and the sites the assistant reads see this server's address. The administrator can see which sites were opened.");
  await expect(explanation(page)).not.toContainText("reads this conversation once again");
  await expect(explanation(page).getByRole("checkbox", { name: "Also in new chats" })).not.toBeChecked();
  await pictures(page, "explained", explanation(page));
  await explanation(page).getByRole("button", { name: "Cancel" }).click();
  await expect(explanation(page)).toHaveCount(0);
  await expect(globe(page)).toBeFocused();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  expect(await settings()).toBeNull();
  // In a conversation that has begun, the model has to read everything once more.
  await send(page, "hello");
  await replied(page, "Hello from the model.");
  await globe(page).click();
  await expect(explanation(page)).toContainText("The model then reads this conversation once again, which can take a while.");
  await explanation(page).getByRole("button", { name: "Switch on" }).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(settings).toBe(false);
  await pictures(page, "on", page.locator(".composer"));
  await globe(page).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  await globe(page).click();
  await expect(explanation(page)).toHaveCount(0);
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  const [conversation] = await ada.call("conversations.list", {});
  expect(conversation?.web).toBe("on");
  await page.reload();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  // Without the tick a new chat begins without it.
  await home(page, server);
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
});

test("with the tick new chats begin with the web, but not one that leaves no trace", async ({ admin: page, server, web }) => {
  const ada = await searching(server, web);
  const chats = async () => (await ada.call("conversations.list", {})).map((each) => each.web ?? "none");
  await box(page).fill("one");
  await globe(page).click();
  // Return on the tick must not send the message behind it.
  await explanation(page).getByRole("checkbox", { name: "Also in new chats" }).check();
  await page.keyboard.press("Enter");
  await expect(explanation(page)).toBeVisible();
  await explanation(page).getByRole("button", { name: "Switch on" }).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  await send(page, "one");
  await replied(page, "Hello from the model.");
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  await home(page, server);
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  const incognito = page.getByRole("switch", { name: "Incognito" });
  await incognito.click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  await incognito.click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  await globe(page).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  await send(page, "two");
  await replied(page, "Hello from the model.");
  await expect(globe(page)).toHaveAttribute("aria-pressed", "false");
  expect((await chats()).toSorted()).toEqual(["off", "on"]);
  // Agent work follows the same setting.
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
});

test("a search is one row that opens to its pages, also to one that could not be read", async ({ admin: page, server, web, script }) => {
  site(web, "example.org", { "/": html("Timetable") });
  site(web, "two.example", { "/": html("Harbour") });
  site(web, "three.example", { "/": html("Pier") });
  site(web, "four.example", { "/": html("Boats") });
  site(web, "shop.example", { "/": scripts });
  const ada = await searching(server, web, "http://shop.example/", "http://example.org/", "http://two.example/", "http://three.example/", "http://four.example/");
  await explained(ada);
  await globe(page).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  script(inTurn({ name: "find", args: { kind: "web", query: "ferry times" } }, { name: "read", args: { path: "/web/2" } }));
  await send(page, "When does it sail?");
  await replied(page, "Done 1.");
  const row = page.locator("details.tool").first();
  await expect(row.locator("summary")).toContainText(/Read [a-z]+\.example|Read example\.org/);
  await expect(row.locator("summary")).toContainText("and 2 more");
  await row.locator("summary").click();
  await expect(row).toContainText("Searched for: ferry times");
  const pages = row.getByRole("list", { name: "Pages" }).getByRole("listitem");
  await expect(pages).toHaveCount(5);
  await expect(pages.filter({ hasText: "shop.example" })).toContainText("Could not be read");
  await expect(pages.filter({ hasText: "shop.example" })).toContainText("This page shows its text only with scripts, which are not run here.");
  await expect(pages.filter({ hasText: "example.org" })).toContainText("Timetable");
  await pictures(page, "row", row);
  await send(page, "Read the second");
  await replied(page, "Done 2.");
  await expect(page.locator("details.tool").nth(1).locator("summary")).toContainText(/^Read \S+/);
});

test("a search that is under way says what it looks for", async ({ admin: page, server, web, script }) => {
  const ada = await searching(server, web);
  web.site("search.home", () => ({ headers: { "content-type": "application/json" }, body: JSON.stringify({ results: [] }), delayMs: 3000 }), ["192.168.1.30"]);
  await explained(ada);
  await globe(page).click();
  script(inTurn({ name: "find", args: { kind: "web", query: "ferry times" } }));
  await send(page, "When does it sail?");
  await expect(page.getByText("Searching the web for ferry times")).toBeVisible();
  await expect(page.getByText("Found nothing for ferry times")).toBeVisible();
});

test("the card of a link shows the whole address, and with its tick the next link shows no card", async ({ admin: page, server, web, script }) => {
  const long = `http://files.example/price-list?id=77&for=${"a".repeat(120)}`;
  site(web, "example.org", { "/": html("Price list", `<p><a href="${long.replaceAll("&", "&amp;")}">One</a> <a href="http://files.example/two">Two</a></p>`) });
  web.site("files.example", (path) => (path === "/robots.txt" ? { status: 404 } : html("Prices")));
  const ada = await client(server);
  await ada.confirmed("web.saveSettings", { pages: true });
  await globe(page).click();
  await expect(explanation(page)).toContainText("The sites the assistant opens see this server's address.");
  await expect(explanation(page)).not.toContainText("Search words");
  await explanation(page).getByRole("button", { name: "Switch on" }).click();
  await expect(globe(page)).toHaveAttribute("aria-pressed", "true");
  const link = (number: number) => ({ name: "read", args: { path: `/web/1/${number}` } });
  script(inTurn({ name: "read", args: { path: "http://example.org/" } }, link(1), link(1), link(2)));
  await send(page, "Read http://example.org/");
  await replied(page, "Done 1.");
  await send(page, "And the prices?");
  await expect(card(page)).toContainText("Open a link from web page 1?");
  await expect(card(page)).toContainText(long);
  await expect(card(page)).toContainText('It stands on "Price list" (example.org). The site it leads to sees this server\'s address and the whole link.');
  const tick = card(page).getByRole("checkbox", { name: "Also other links to files.example in this conversation" });
  await expect(tick).not.toBeChecked();
  await expect(page.getByText("Opening link 1 on web page 1")).toBeVisible();
  expect(opened(web)).toEqual(["example.org/"]);
  await pictures(page, "card", card(page));
  const [above, below] = await Promise.all([tick.boundingBox(), card(page).getByRole("button", { name: /^Allow/ }).boundingBox()]);
  expect(above?.y).toBeLessThan(below?.y ?? 0);
  await card(page).getByRole("button", { name: /^Do not allow/ }).click();
  await replied(page, "Done 2.");
  const refused = page.locator("details.tool").nth(1);
  await expect(refused.locator("summary")).toContainText("Open link 1 on web page 1");
  await expect(refused.locator("summary")).toContainText("Not allowed");
  await send(page, "Do it");
  await tick.check();
  await card(page).getByRole("button", { name: /^Allow/ }).click();
  await replied(page, "Done 3.");
  await send(page, "And the other");
  await replied(page, "Done 4.");
  await expect(card(page)).toHaveCount(0);
  expect(opened(web)).toEqual(["example.org/", long.replace("http://", ""), "files.example/two"]);
});

test("the globe says why it cannot be used: with a model that calls no tools, and while the server is offline", async ({ admin: page, server, web }) => {
  const ada = await searching(server, web);
  await ada.confirmed("server.updateSettings", { offline: true });
  await expect(globe(page)).toHaveAttribute("aria-description", "The server's offline mode is on.");
  await ada.confirmed("server.updateSettings", { offline: false });
  await expect(globe(page)).not.toHaveAttribute("aria-disabled", "true");
  const { connections } = server.core.services;
  const [connection] = connections.list((await import("../../packages/core/src/storage/secrets.ts")).SERVER_OWNER);
  connections.updateModel("ada", { connectionId: connection?.id as string, model: "fake-model" }, { tools: false });
  await home(page, server);
  await expect(globe(page)).toHaveAttribute("aria-disabled", "true");
  await expect(globe(page)).toHaveAttribute("aria-description", "This model cannot look things up by itself. Research still works.");
  await globe(page).click({ force: true });
  await expect(explanation(page)).toHaveCount(0);
  await send(page, "hello");
  await replied(page, "Hello from the model.");
  await expect(globe(page)).toHaveAttribute("aria-description", "This model cannot look things up by itself. Research still works.");
});

test("the globe goes away when the administrator switches the web off, and moves nothing beside it", async ({ admin: page, server, web }) => {
  const ada = await searching(server, web);
  const { connections } = server.core.services;
  const [connection] = connections.list((await import("../../packages/core/src/storage/secrets.ts")).SERVER_OWNER);
  connections.updateModel("ada", { connectionId: connection?.id as string, model: "fake-model" }, { reasoning: true });
  await home(page, server);
  const places = async () => {
    const all: unknown[] = [];
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const part of [".composer-line .button-primary", ".picker:not(.picker-effort)", ".picker-effort", ".meter", ".composer-row > :first-child"]) all.push(await page.locator(`.composer ${part}`).filter({ visible: true }).boundingBox({ timeout: 500 }).catch(() => null));
    }
    return all;
  };
  const without = async (there: unknown[]) => {
    await ada.confirmed("web.saveSettings", { provider: "none", pages: false });
    await expect(globe(page)).toHaveCount(0);
    expect(await places()).toEqual(there);
    await ada.confirmed("web.saveSettings", { pages: true });
    await expect(globe(page)).toBeVisible();
  };
  await expect(globe(page)).toBeVisible();
  // On the narrowest phone the name of the model gives way.
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await cutOff(page.locator(".composer-row"))).toEqual([]);
  // Where nothing is searched there is no button for research, so the globe alone comes and goes.
  await ada.confirmed("web.saveSettings", { provider: "none", pages: true });
  await expect(page.getByRole("button", { name: "Research", exact: true })).toHaveCount(0);
  await without(await places());
  await send(page, "hello");
  await replied(page, "Hello from the model.");
  await expect(page.locator(".composer .meter")).toBeVisible();
  await without(await places());
});

test("on a phone the globe lies under none of the controls of agent work, where a long name gives way", async ({ admin: page, server }) => {
  const ada = await client(server);
  await ada.confirmed("web.saveSettings", { pages: true });
  const { connections } = server.core.services;
  const [connection] = connections.list((await import("../../packages/core/src/storage/secrets.ts")).SERVER_OWNER);
  connections.updateModel("ada", { connectionId: connection?.id as string, model: "fake-model" }, { reasoning: true });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await page.reload();
  await send(page, "hello");
  await replied(page, "Hello from the model.");
  await expect(page.locator(".composer .meter")).toBeVisible();
  // Letters are wider on some systems than on others.
  await page.locator("html").evaluate((root) => root.style.setProperty("--sans", 'Verdana, "DejaVu Sans", sans-serif'));
  const [work] = await ada.call("conversations.list", {});
  for (const mode of ["ask", "accept-edits"] as const) {
    await ada.call("conversations.update", { id: work?.id as string, mode });
    await expect(page.getByRole("button", { name: mode === "ask" ? /: Ask$/ : /: Accept edits$/ })).toBeVisible();
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 640 });
      const places = await page.locator(".composer-row button").filter({ visible: true }).evaluateAll((all) => all.map((each) => { const { left, right } = each.getBoundingClientRect(); return { left, right }; }));
      expect(places).toHaveLength(6);
      for (const [index, { left }] of places.entries()) expect(left, `${mode}, control ${index} at ${width} pixels`).toBeGreaterThanOrEqual((places[index - 1]?.right ?? 0) - 0.5);
      if (process.env.NH_SCREENSHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `test-results/change-model/agent-${mode}-${width}.png` }); }
      expect(places[2] && places[2].right - places[2].left, `the model's control at ${width} pixels`).toBeGreaterThan(24);
      if (mode === "ask") expect(await page.locator(".composer-row .picker-text").filter({ visible: true }).evaluateAll((all) => all.filter((each) => each.scrollWidth > each.clientWidth).map((each) => each.textContent)), `cut off at ${width} pixels`).toEqual([]);
    }
  }
});

test("a job and a schedule use the web only when their form says so", async ({ admin: page, server, web }) => {
  const ada = await searching(server, web);
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  const dialog = page.locator("dialog[open]"), use = dialog.getByRole("switch", { name: "Let it use the web" });
  await page.getByRole("button", { name: "Start a job" }).click();
  await expect(use).toHaveAttribute("aria-checked", "false");
  await expect(dialog).toContainText("Its search words go to SearXNG at search.home without asking you.");
  await dialog.getByLabel("What should be done?").fill("Look up the ferry");
  await use.click();
  await use.scrollIntoViewIfNeeded();
  await pictures(page, "job", dialog);
  await dialog.getByRole("button", { name: "Start", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await ada.call("jobs.list", {})).map((job) => job.web)).toEqual([true]);

  await page.getByRole("button", { name: "New schedule" }).click();
  await dialog.getByLabel("What should be done?").fill("Look up the ferry");
  await dialog.getByLabel("Name", { exact: true }).fill("Ferry");
  await use.click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const schedule = async () => (await ada.call("schedules.list", {}))[0];
  expect((await schedule())?.web).toBe(true);
  // With the web off for everyone the rest can still be changed, and the switch can only be turned off.
  await ada.confirmed("web.saveSettings", { provider: "none", pages: false });
  await page.getByRole("button", { name: /^Edit: / }).click();
  await expect(use).toHaveAttribute("aria-checked", "true");
  await expect(dialog).toContainText("The administrator has not switched the web on.");
  await dialog.getByLabel("Name", { exact: true }).fill("Boat");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => { const { name, web: uses } = (await schedule()) ?? {}; return [name, uses]; }).toEqual(["Boat", true]);
  await page.getByRole("button", { name: /^Edit: / }).click();
  await use.click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await schedule())?.web).toBe(false);
});
