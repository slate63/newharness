import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { type ServiceEntry, services } from "../../packages/core/src/connectors/services.ts";
import { TestClient } from "../fixtures/client.ts";
import { startSignInConnector } from "../fixtures/mcp/oauth-http.ts";
import { FakeWeb } from "../fixtures/fake-web.ts";
import { ConnectionHistory } from "../../packages/core/src/connectors/history.ts";
import { leavingOn, stepsOf } from "../fixtures/leaving.ts";
import { startChangesTools } from "../fixtures/mcp/changes-tools.ts";
import { filePart, imagePart, startFiles } from "../fixtures/mcp/files-http.ts";
import { drawnPng } from "../fixtures/pictures.ts";
import { startLooksAndPosts } from "../fixtures/mcp/looks-and-posts.ts";
import { type DavServer, startDavServer } from "../fixtures/dav-server.ts";
import { startMailServer } from "../fixtures/mail-server.ts";
import { startNextcloud } from "../fixtures/nextcloud.ts";
import { type Certificate, makeCertificate } from "../fixtures/sealed.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, send, test } from "./helpers.ts";
import { fits } from "./making.ts";

const pasteReturn = "http://localhost:47813/return";
type Provider = Awaited<ReturnType<typeof startSignInConnector>>;

/** A person who opens the server at an address without https that is not `localhost`, with an MCP server that waits for a sign-in. */
async function atHome(page: Page, server: TestServer, provider: Provider, transport: { clientId?: string } = {}): Promise<{ client: TestClient; id: string }> {
  const origin = `http://127.0.0.1:${server.port}`;
  await server.administrator();
  const client = new TestClient(server.port, origin, new URL(origin).host);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  const hosts = [provider.url, provider.provider].map((url) => new URL(url));
  const { allowedPrivate, hostList } = await client.call("server.settings", {});
  await client.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, ...hosts.map((url) => url.host)], hostList: [...hostList, ...hosts.map((url) => url.hostname)] });
  const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: { type: "remote", url: provider.url, headers: {}, secretHeaders: [], clientId: "", ...transport } });
  await client.confirmed("connectors.enable", { id, enabled: true });
  await client.confirmed("connectors.consent", { id, consent: new URL(provider.url).host, hosts: ["localhost"] });
  await page.goto(`${origin}/#/mcp/${id}`);
  await page.getByLabel(/^username/i).fill("ada");
  await page.locator("input[type=password]").fill(password);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Needs sign-in", { exact: true })).toBeVisible();
  return { client, id };
}
const dialogOf = (page: Page) => page.locator("dialog[open]");
const fieldOf = (page: Page) => dialogOf(page).getByRole("textbox", { name: "Address of that page" });
/** Opens the service's page, which agrees at once. Returns the address that the browser then cannot open. */
async function openAndCopy(page: Page): Promise<string> {
  const sent = page.context().waitForEvent("request", (request) => request.url().startsWith(pasteReturn));
  const [tab] = await Promise.all([page.context().waitForEvent("page"), dialogOf(page).getByRole("button", { name: "Open the sign-in page" }).click()]);
  const address = (await sent).url();
  await tab.close();
  return address;
}
/** Four pictures of the page as it is now. Nothing may stick out at the side. */
async function shots(page: Page, name: string): Promise<void> {
  const before = page.viewportSize();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 1100 });
    await page.emulateMedia({ colorScheme });
    // On a narrow window the menu slides away first.
    await page.waitForTimeout(400);
    await fits(page);
    await page.screenshot({ path: `test-results/${name}-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  if (before) await page.setViewportSize(before);
}
/** Ada once more, beside the page, with what is needed to connect MCP servers and use them in a chat. */
async function beside(server: TestServer): Promise<Awaited<ReturnType<typeof leavingOn>> & { open: (url: string) => Promise<unknown>; end: () => Promise<void> }> {
  const cleanup: (() => unknown)[] = [];
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  const h = await leavingOn(server, client, cleanup);
  const open = async (url: string) => client.confirmed("server.updateSettings", { allowedPrivate: [...(await client.call("server.settings", {})).allowedPrivate, new URL(url).host] });
  return { ...h, open, end: async () => { client.close(); for (const stop of cleanup) await stop(); } };
}

/** The dialog underneath has a password field too, so the one that asks has to be there first. */
const confirm = async (page: Page) => { await expect(page.getByRole("heading", { name: "Enter your password" })).toBeVisible(); await confirmPassword(page); };
async function pictures(page: Page, name: string): Promise<void> {
  const before = page.viewportSize();
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      // On a narrow window the menu slides away first.
      await page.waitForTimeout(400);
      expect(await page.evaluate("(() => { const box = document.querySelector('dialog[open]'); return box === null || box.scrollWidth <= box.clientWidth; })()"), "nothing is cut off at the side").toBe(true);
      const box = await dialogOf(page).boundingBox();
      if (box) expect(Math.abs(box.x + box.width / 2 - width / 2), "the dialog stands in the middle").toBeLessThan(2);
      await page.screenshot({ path: `test-results/services-${name}-${width}-${colorScheme}.png` });
    }
  }
  if (before) await page.setViewportSize(before);
}

test("pasting finishes the sign-in and closes the dialog", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn, { scopes: ["notes.read", "notes.write"] });
  try {
    await atHome(page, server, provider);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    // What happens next is explained before another page covers this one.
    await dialogOf(page).getByRole("checkbox", { name: "notes.read" }).check();
    await dialogOf(page).getByRole("button", { name: "Continue" }).click();
    await expect(dialogOf(page).getByRole("listitem")).toHaveCount(3);
    await expect(dialogOf(page).getByText("That is expected.")).toBeVisible();
    const finish = dialogOf(page).getByRole("button", { name: "Finish" });
    await expect(finish).toHaveAttribute("title", "Paste the address first.");
    await pictures(page, "steps");
    const address = await openAndCopy(page);
    await fieldOf(page).fill(address);
    await pictures(page, "pasted");
    await finish.click();
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
    expect(provider.asked).toEqual(["notes.read"]);
  } finally { provider.close(); }
});

test("a wrong paste says what the right one looks like and keeps the field", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn);
  try {
    await atHome(page, server, provider);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const address = await openAndCopy(page);
    await fieldOf(page).fill("https://example.com/notes");
    await page.keyboard.press("Enter");
    await expect(dialogOf(page).getByRole("alert")).toHaveText("That is not the address from the sign-in. It starts with http://localhost:47813/return.");
    await expect(fieldOf(page)).toHaveValue("https://example.com/notes");
    // On a small phone the button stays in sight, however long the steps are.
    await page.setViewportSize({ width: 375, height: 560 });
    await expect(dialogOf(page).getByRole("button", { name: "Finish" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: "test-results/services-small-phone.png" });
    await page.setViewportSize({ width: 1280, height: 720 });
    await pictures(page, "wrong");
    // The same sign-in still counts.
    await fieldOf(page).fill(address);
    await page.keyboard.press("Enter");
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  } finally { provider.close(); }
});

test("an address that no longer counts leads to a new start", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn);
  try {
    await atHome(page, server, provider);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const address = await openAndCopy(page);
    provider.forgetCodes();
    await fieldOf(page).fill(address);
    await page.keyboard.press("Enter");
    await expect(dialogOf(page).getByRole("alert")).toContainText("The service no longer accepts this address.");
    await expect(fieldOf(page)).toHaveCount(0);
    await dialogOf(page).getByRole("button", { name: "Start again" }).click();
    await expect(fieldOf(page)).toHaveValue("");
    await expect(dialogOf(page).getByRole("alert")).toHaveCount(0);
    await fieldOf(page).fill(await openAndCopy(page));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  } finally { provider.close(); }
});

test("a start that failed forgets nothing when it is tried again", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn, { scopes: ["notes.read", "notes.write"] });
  let fails = false;
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    const core = socket.connectToServer();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: number; method: string };
      if (!fails || request.method !== "connectors.signIn") return core.send(message);
      fails = false;
      socket.send(JSON.stringify({ id: request.id, error: { code: "unavailable", message: "The sign-in could not start: no answer" } }));
    });
  });
  try {
    const { client, id } = await atHome(page, server, provider);
    // Chosen once already, so it is ticked the next time.
    const { url } = await client.call("connectors.signIn", { id, scopes: ["notes.read"] });
    const answer = await fetch(url, { redirect: "manual" });
    await client.call("connectors.finishSignIn", { id, address: answer.headers.get("location") ?? "" });
    await client.call("connectors.signOut", { id });
    fails = true;
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialogOf(page).getByRole("alert")).toContainText("no answer");
    await dialogOf(page).getByRole("button", { name: "Start again" }).click();
    await expect(dialogOf(page).getByRole("checkbox", { name: "notes.read" })).toBeChecked();
    await expect(dialogOf(page).getByRole("checkbox", { name: "notes.write" })).not.toBeChecked();
  } finally { provider.close(); }
});

test("the time left counts down and at 0 offers to start again", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn);
  try {
    await page.clock.install();
    await atHome(page, server, provider);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialogOf(page).getByText("14 minutes left")).toBeVisible();
    await page.clock.fastForward("05:00");
    await expect(dialogOf(page).getByText("9 minutes left")).toBeVisible();
    await page.clock.fastForward("09:20");
    await expect(dialogOf(page).getByText(/^\d\d seconds left$/)).toBeVisible();
    await page.clock.fastForward("01:00");
    await expect(dialogOf(page).getByRole("alert")).toHaveText("The time for this sign-in is over.");
    await expect(fieldOf(page)).toHaveCount(0);
    await pictures(page, "over");
    await dialogOf(page).getByRole("button", { name: "Start again" }).click();
    await expect(fieldOf(page)).toBeVisible();
    await expect(dialogOf(page).getByText(/left$/)).toBeVisible();
  } finally { provider.close(); }
});

test("the other return can be chosen", async ({ page, server }) => {
  // This service sends people back to the server's own address and nowhere else.
  const provider = await startSignInConnector(`http://127.0.0.1:${server.port}/api/connector-return`);
  try {
    await atHome(page, server, provider, { clientId: "notes-app" });
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(fieldOf(page)).toBeVisible();
    await dialogOf(page).getByRole("button", { name: "The service shows an error about the return address" }).click();
    await expect(dialogOf(page).getByRole("status")).toContainText("Open the sign-in page again.");
    await expect(fieldOf(page)).toHaveCount(0);
    await pictures(page, "other");
    const [tab] = await Promise.all([page.context().waitForEvent("page"), dialogOf(page).getByRole("button", { name: "Open the sign-in page" }).click()]);
    await expect(tab.getByRole("heading", { name: "Signed in" })).toBeVisible();
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
  } finally { provider.close(); }
});

test("a client ID can have a secret, which is kept and never shown again", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn, { secret: "app-secret-1" });
  try {
    const { client, id } = await atHome(page, server, provider);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const save = dialogOf(page).getByRole("button", { name: "Save", exact: true });
    await dialogOf(page).getByRole("checkbox", { name: "The service also gave me a client secret" }).check();
    await expect(save).toHaveAttribute("title", "Enter the client ID that the secret belongs to.");
    await dialogOf(page).getByLabel("Client ID").fill("notes-app");
    await save.click();
    await confirm(page);
    // Left out, it is asked for like any other value.
    await page.getByRole("button", { name: "Enter values" }).first().click();
    await dialogOf(page).getByLabel("Client secret").fill("app-secret-1");
    await dialogOf(page).getByRole("button", { name: "Save values" }).click();
    await confirm(page);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await fieldOf(page).fill(await openAndCopy(page));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(dialogOf(page).getByRole("checkbox", { name: "The service also gave me a client secret" })).toBeChecked();
    await dialogOf(page).getByRole("button", { name: "Replace Client secret" }).scrollIntoViewIfNeeded();
    await pictures(page, "secret");
    const saved = (await client.call("connectors.list", {})).find((each) => each.id === id);
    expect(saved?.transport).toMatchObject({ clientId: "notes-app", clientSecret: true });
    expect(await page.content() + JSON.stringify(saved)).not.toContain("app-secret-1");
  } finally { provider.close(); }
});

/** A server that also shows what nobody has tried yet. Every name leads to a pretended web that is empty, so no service is ever contacted. */
const untried = test.extend<{ web: FakeWeb }>({
  // oxlint-disable-next-line no-empty-pattern
  web: async ({}, use) => { await use(new FakeWeb()); },
  server: async ({ web }, use) => {
    const server = await startTestServer({ env: { NH_UNTRIED_SERVICES: "1" }, web });
    await use(server);
    await server.stop();
  },
});
const offered: ServiceEntry[] = [];
test.afterEach(() => { for (const entry of offered.splice(0)) services.splice(services.indexOf(entry), 1); });
/** Puts an entry into the list for one test. */
function offer(change: Partial<ServiceEntry>): void {
  const entry: ServiceEntry = {
    id: "test-notes", name: "Test notes", category: "notes", summary: "Notes for a test", kind: "remote", address: "https://mcp.example.com/mcp", asksAddress: false, hosts: ["mcp.example.com"], shareable: true,
    ways: [{ way: "none", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only", headers: {}, scopes: [] }, { id: "change", title: "Read and change", headers: {}, scopes: [] }],
    reads: ["notes"], changes: ["notes", "folders"], sees: "It sees what the assistant asks for.", manageUrl: "", checked: "2026-12-22", quietTools: [], ...change,
  };
  services.push(entry);
  offered.push(entry);
}
const keyWay: ServiceEntry["ways"][number] = { way: "key", steps: [], wanted: [{ name: "key", title: "Access token", help: "", secret: true, required: true, initial: "" }] };
const openList = async (page: Page) => { await page.evaluate("location.hash = '#/mcp'"); await page.getByRole("button", { name: "Add an MCP server" }).click(); };
const rows = (page: Page) => dialogOf(page).getByRole("list").getByRole("button");
const pick = (page: Page, name: string) => rows(page).filter({ hasText: name }).first().click();
const connect = (page: Page) => dialogOf(page).getByRole("button", { name: "Connect", exact: true });
/** Letters as wide as those of the system font are on some computers, on the narrowest phone, in both colours. */
async function narrow(page: Page, name: string): Promise<void> {
  const before = page.viewportSize();
  await page.locator("html").evaluate((root) => root.style.setProperty("--sans", 'Verdana, "DejaVu Sans", sans-serif'));
  await page.setViewportSize({ width: 320, height: 720 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    expect(await page.evaluate("[...document.querySelectorAll('dialog[open], dialog[open] *, html')].filter((each) => each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).overflowX !== 'visible' && !each.matches('input, .visually-hidden')).map((each) => each.className || each.tagName)"), "nothing is cut off at the side").toEqual([]);
    await page.screenshot({ path: `test-results/services-${name}-320-${colorScheme}.png` });
  }
  await page.locator("html").evaluate((root) => root.style.removeProperty("--sans"));
  if (before) await page.setViewportSize(before);
}

test("a list without services says why and leads to the address", async ({ admin: page }) => {
  await openList(page);
  await expect(dialogOf(page).getByRole("button", { name: "Choose a service" })).toHaveAttribute("aria-pressed", "true");
  await expect(dialogOf(page).getByText("There is no service to choose here yet.")).toBeVisible();
  await expect(dialogOf(page).getByRole("searchbox")).toHaveCount(0);
  await pictures(page, "empty");
  await narrow(page, "empty");
  await dialogOf(page).getByRole("button", { name: "Enter an address" }).click();
  await expect(dialogOf(page).getByLabel("Address", { exact: true })).toBeVisible();
  await expect(dialogOf(page).getByRole("button", { name: "Address", exact: true })).toHaveAttribute("aria-pressed", "true");
});

untried("search finds a service by what it does", async ({ admin: page, web }) => {
  await openList(page);
  await expect(rows(page)).toHaveCount(services.length);
  await expect(dialogOf(page).getByRole("heading", { level: 3 })).toHaveText(["Mail and calendar", "Files", "Notes and tasks", "Work", "Code", "Home", "Reference"]);
  // Nobody has signed in to any of them yet, and that is said.
  await expect(rows(page).filter({ hasText: "Not tried yet" })).toHaveCount(services.length);
  await pictures(page, "list");
  await narrow(page, "list");
  const search = dialogOf(page).getByRole("searchbox", { name: "Search services" });
  await search.fill("merge requests");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("GitLab");
  await search.fill("calendar google");
  await expect(rows(page).filter({ hasText: "Google Calendar" })).toBeVisible();
  await search.fill("submarines");
  await expect(dialogOf(page).getByRole("status")).toHaveText("No service matches that.");
  await search.fill("issues and projects");
  await pick(page, "Linear");
  // Everything about it is said before anything is contacted, and the person can go back to where they were.
  await expect(dialogOf(page).getByRole("heading", { name: "Linear" })).toBeFocused();
  await expect(dialogOf(page).getByText("mcp.linear.app", { exact: true })).toBeVisible();
  await expect(dialogOf(page).getByRole("radio", { name: "Read only" })).toBeChecked();
  await expect(dialogOf(page).getByRole("radio", { name: "Only me" })).toBeChecked();
  await pictures(page, "page");
  await dialogOf(page).getByRole("radio", { name: "With a key" }).check();
  await expect(connect(page)).toHaveAttribute("title", "API key is missing.");
  await dialogOf(page).getByRole("radio", { name: "Everyone" }).check();
  await expect(dialogOf(page).getByText("Everyone gives a key of their own.")).toBeVisible();
  await dialogOf(page).getByRole("radio", { name: "Sign in", exact: true }).check();
  await expect(dialogOf(page).getByText("Everyone signs in for themselves.")).toBeVisible();
  await expect(dialogOf(page).getByText("Adds mcp.linear.app to the list of allowed hosts. Commands in members' workspaces may then reach them too.")).toBeVisible();
  await narrow(page, "page");
  await dialogOf(page).getByRole("button", { name: "All services" }).click();
  await expect(search).toHaveValue("issues and projects");
  await expect(rows(page).filter({ hasText: "Linear" })).toBeFocused();
  expect(web.lookups()).toEqual([]);
});

untried("numbered steps open a page and copy a value", async ({ admin: page }) => {
  await openList(page);
  await pick(page, "Slack");
  await expect(dialogOf(page).getByRole("listitem").filter({ hasText: "redirect URL" }).locator("code")).toHaveText(`http://localhost:${new URL(page.url()).port}/api/connector-return`);
  await expect(dialogOf(page).getByRole("button", { name: "Open api.slack.com" })).toBeVisible();
  await page.evaluate("document.addEventListener('copy', () => { document.title = 'copied'; }); navigator.clipboard.writeText = async (text) => { document.title = text; }");
  await dialogOf(page).getByRole("listitem").filter({ hasText: "redirect URL" }).getByRole("button", { name: "Copy" }).click();
  await expect(page).toHaveTitle(/\/api\/connector-return$/);
  await pictures(page, "own-app");
  await narrow(page, "own-app");
  await dialogOf(page).getByRole("button", { name: "All services" }).click();
  await pick(page, "Gmail");
  await expect(dialogOf(page).getByText("This one can only be added for yourself.")).toBeVisible();
  await expect(dialogOf(page).getByRole("radio", { name: "Everyone" })).toHaveCount(0);
});

test("a member sees why a service is blocked", async ({ page, server }) => {
  offer({});
  const ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { username: "bob", code, password });
  await page.goto(`http://localhost:${server.port}/`);
  await page.getByLabel(/^username/i).fill("bob");
  await page.locator("input[type=password]").fill(password);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await openList(page);
  await expect(rows(page)).toContainText("Your administrator has to allow mcp.example.com first.");
  await pictures(page, "blocked-list");
  await pick(page, "Test notes");
  await expect(connect(page)).toHaveAttribute("title", "Your administrator has to allow mcp.example.com first.");
  await expect(dialogOf(page).locator("form").getByText("Your administrator has to allow mcp.example.com first.")).toBeVisible();
  // What only an administrator can do is not offered.
  await expect(dialogOf(page).getByRole("checkbox")).toHaveCount(0);
  await expect(dialogOf(page).getByRole("radio", { name: "Everyone" })).toHaveCount(0);
  await pictures(page, "blocked");
});

test("from choosing to signed in with one password", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn, { scopes: ["notes.read", "notes.write"] });
  try {
    const { client, id } = await atHome(page, server, provider);
    await client.confirmed("connectors.delete", { id });
    offer({ address: provider.url, hosts: [new URL(provider.url).host, new URL(provider.provider).host], ways: [{ way: "register", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only", headers: {}, scopes: ["notes.read"] }], quietTools: ["read_note"] });
    const before = provider.received.length;
    await openList(page);
    await pick(page, "Test notes");
    await expect(dialogOf(page).getByText(new URL(provider.provider).host, { exact: true })).toBeVisible();
    await expect(dialogOf(page).getByText(/^Checked on /)).toBeVisible();
    await dialogOf(page).getByRole("checkbox", { name: "Let the assistant read without asking" }).check();
    expect(provider.received.length).toBe(before);
    await connect(page).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("heading", { name: "Sign in to Test notes" })).toBeVisible();
    await fieldOf(page).fill(await openAndCopy(page));
    await page.keyboard.press("Enter");
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(page.getByText("Test notes is connected.")).toBeVisible();
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
    expect(provider.asked).toEqual(["notes.read"]);
    // A second one of the same service gets a name that is free.
    await openList(page);
    await pick(page, "Test notes");
    await expect(dialogOf(page).getByLabel("Name", { exact: true })).toHaveValue("Test notes 2");
    await dialogOf(page).getByLabel("Name", { exact: true }).fill("test-notes");
    await connect(page).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("alert")).toContainText("Another MCP server has that name.");
    await expect(dialogOf(page).getByLabel("Name", { exact: true })).toHaveValue("test-notes 2");
    await page.setViewportSize({ width: 320, height: 560 });
    await dialogOf(page).getByLabel("Name", { exact: true }).fill("test-notes");
    await connect(page).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("alert")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 720 });
    await pictures(page, "name-taken");
  } finally { provider.close(); }
});

test("a service at home asks for its address, and the server reaches it only after a tick", async ({ admin: page }) => {
  const board = await startLooksAndPosts();
  try {
    const at = new URL(board.url);
    offer({ id: "home", name: "Test home", category: "home", summary: "Lights", address: `http://{host}:8123${at.pathname}`, asksAddress: true, hosts: ["{host}"], key: "bearer", ways: [keyWay], access: [{ id: "change", title: "What you choose there", headers: {}, scopes: [] }] });
    await openList(page);
    await pick(page, "Test home");
    await expect(dialogOf(page).getByText("the address you enter below")).toBeVisible();
    const address = dialogOf(page).getByLabel("Address of your Test home");
    await address.fill("two words");
    await expect(connect(page)).toHaveAttribute("title", /^That address is not valid/);
    await address.fill("homeassistant.local");
    await expect(dialogOf(page).getByText("homeassistant.local:8123", { exact: true })).toBeVisible();
    await address.fill(at.host);
    await dialogOf(page).getByLabel("Access token").fill("key-heron-4711");
    const tick = dialogOf(page).getByRole("checkbox", { name: "Let the server reach this private address" });
    await expect(connect(page)).toHaveAttribute("title", 'Tick "Let the server reach this private address" first.');
    await tick.check();
    // The tick was for that address and no other.
    await address.fill("192.168.1.77");
    await expect(tick).not.toBeChecked();
    await address.fill(at.host);
    await tick.check();
    await pictures(page, "home");
    await narrow(page, "home");
    await connect(page).click();
    await confirm(page);
    await expect(page.getByText("Test home is connected.")).toBeVisible();
    await expect(dialogOf(page)).toHaveCount(0);
    expect(await page.content()).not.toContain("key-heron-4711");
  } finally { await board.close(); }
});

test("where the service sends people back by itself, the dialogs end by themselves", async ({ admin: page, server }) => {
  const provider = await startSignInConnector(`http://localhost:${server.port}/api/connector-return`);
  try {
    // Each host is asked for at the time it is needed, when the list did not name it.
    offer({ id: "home", name: "Test home", address: "http://{host}:9/mcp", asksAddress: true, hosts: ["{host}"], ways: [{ way: "register", steps: [], wanted: [] }] });
    const { writeServerSettings, readServerSettings } = await import("../../packages/core/src/storage/settings.ts");
    const { db } = server.core.services;
    writeServerSettings(db, { allowedPrivate: [...readServerSettings(db).allowedPrivate, new URL(provider.url).host, new URL(provider.provider).host] });
    await openList(page);
    await pick(page, "Test home");
    await dialogOf(page).getByLabel("Address of your Test home").fill(new URL(provider.url).host);
    // It is allowed already, so nothing is asked twice.
    await expect(dialogOf(page).getByRole("checkbox", { name: "Let the server reach this private address" })).toHaveCount(0);
    await connect(page).click();
    await confirm(page);
    await dialogOf(page).getByRole("button", { name: "Allow localhost" }).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("heading", { name: "Sign in to Test home" })).toBeVisible();
    const [tab] = await Promise.all([page.waitForEvent("popup"), dialogOf(page).getByRole("button", { name: "Open the sign-in page" }).click()]);
    await expect(tab.getByRole("heading", { name: "Signed in" })).toBeVisible();
    await expect(page.getByText("Test home is connected.")).toBeVisible();
    await expect(dialogOf(page)).toHaveCount(0);
  } finally { provider.close(); }
});

test("a wrong key leads to no sign-in", async ({ admin: page, server }) => {
  const closed = createServer((_request, response) => response.writeHead(401, { "www-authenticate": "Bearer" }).end());
  await new Promise<void>((resolve) => { closed.listen(0, "127.0.0.1", resolve); });
  try {
    offer({ id: "home", name: "Test home", address: "http://{host}:9/mcp", asksAddress: true, hosts: ["{host}"], key: "bearer", ways: [keyWay] });
    await openList(page);
    await pick(page, "Test home");
    await dialogOf(page).getByLabel("Address of your Test home").fill(`127.0.0.1:${(closed.address() as AddressInfo).port}`);
    await dialogOf(page).getByLabel("Access token").fill("key-heron-4711");
    await dialogOf(page).getByRole("checkbox", { name: "Let the server reach this private address" }).check();
    await connect(page).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("heading", { name: "Test home could not be connected" })).toBeVisible();
    await expect(dialogOf(page).getByRole("button", { name: "Open the sign-in page" })).toHaveCount(0);
    expect(server.log.join("\n") + await page.content()).not.toContain("key-heron-4711");
  } finally { closed.close(); }
});

test("a service that does not answer as expected says so and leads to its page", async ({ admin: page, server }) => {
  offer({ id: "home", name: "Test home", category: "home", address: "http://{host}:9/mcp", asksAddress: true, hosts: ["{host}"] });
  await openList(page);
  await pick(page, "Test home");
  // The model program of this test is no MCP server.
  await dialogOf(page).getByLabel("Address of your Test home").fill(`127.0.0.1:${server.modelPort}`);
  await expect(dialogOf(page).getByRole("checkbox", { name: "Let the server reach this private address" })).toHaveCount(0);
  await connect(page).click();
  await confirm(page);
  await expect(dialogOf(page).getByRole("heading", { name: "Test home could not be connected" })).toBeVisible();
  await expect(dialogOf(page).getByRole("alert")).toBeVisible();
  await pictures(page, "failed");
  await dialogOf(page).getByRole("button", { name: "Open its page" }).click();
  await expect(dialogOf(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Test home" })).toBeVisible();
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
});

test("Address, Program, Config file and Bundle work as before", async ({ admin: page }) => {
  await openList(page);
  const way = (name: string) => dialogOf(page).getByRole("group", { name: "How to add it" }).getByRole("button", { name, exact: true });
  await way("Program").click();
  await expect(dialogOf(page).getByLabel("Command")).toBeVisible();
  await way("Config file").click();
  await expect(dialogOf(page).getByRole("button", { name: "Read it" })).toBeVisible();
  await way("Bundle").click();
  await expect(dialogOf(page).getByRole("button", { name: "Choose a bundle" })).toBeVisible();
  await way("Address").click();
  await dialogOf(page).getByLabel("Name", { exact: true }).fill("Board");
  await dialogOf(page).getByLabel("Address", { exact: true }).fill("https://board.example/mcp");
  await dialogOf(page).getByRole("button", { name: "Save", exact: true }).click();
  await confirm(page);
  await expect(page.getByRole("link", { name: "Board" })).toBeVisible();
});

test("what a tool gave stands under its call: files, links with their whole address, and what is only for the person", async ({ admin: page, server }) => {
  const cleanup: (() => unknown)[] = [];
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  try {
    const h = await leavingOn(server, client, cleanup);
    const files = await startFiles();
    cleanup.push(files.close);
    await client.confirmed("server.updateSettings", { allowedPrivate: [...(await client.call("server.settings", {})).allowedPrivate, new URL(files.url).host] });
    h.services.connectors.setTool(h.space.id, await h.save("Files", files.url), "chart", "allow");
    const id = await h.chat();
    const link = (uri: string, title: string) => ({ type: "resource_link" as const, uri, name: title, title });
    const far = `https://plans.example/garden/2026?token=${"long".repeat(40)}#beds`;
    files.answers.tool = { content: [
      { type: "text", text: "The plan is ready." }, imagePart(drawnPng(400, 240)), filePart("files://garden plan.pdf", Buffer.from("%PDF-1.7\n%plan")),
      link(far, "The plan on the web"), link("notes://garden/7", "**Notes** <b>on the beds</b>"),
      { type: "text", text: "Your code for the gate is 4711.\n<b>Do not share it.</b>", annotations: { audience: ["user"] } },
    ] };
    server.model.script = (request) => (stepsOf(request) ? { text: "Here is the plan." } : { calls: [{ name: "call_tool", args: { name: "files.chart", arguments: {} } }] });
    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    await send(page, "Draw the garden");
    await expect(page.getByRole("article").getByText("Here is the plan.")).toBeVisible();
    const cards = page.getByRole("list", { name: "Files", exact: true });
    await expect(cards.getByRole("listitem")).toHaveCount(2);
    await expect(cards.getByRole("img", { name: "chart.png" })).toBeVisible();
    await expect(cards.getByText("garden plan.pdf")).toBeVisible();
    const links = page.getByRole("list", { name: "Links from Files" });
    await expect(links.getByRole("listitem")).toHaveCount(2);
    // What opens is the address itself, whole, because the server chose the title.
    const web = links.getByRole("link");
    await expect(web).toHaveText(far);
    await expect(web).toHaveAttribute("href", far);
    await expect(web).toHaveAttribute("rel", "noopener noreferrer");
    await expect(links.getByText("The plan on the web")).toBeVisible();
    await expect(links.getByText("**Notes** <b>on the beds</b>")).toBeVisible();
    await expect(links.getByText("notes://garden/7")).toBeVisible();
    const own = page.getByRole("region", { name: "From Files, only for you" });
    await expect(own).toContainText("Your code for the gate is 4711.\n<b>Do not share it.</b>");
    await expect(page.getByText("The model was not given this text.")).toBeVisible();
    expect(JSON.stringify(server.model.requests)).not.toContain("4711");
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ colorScheme });
      // On a narrow window the menu slides away first.
      await page.waitForTimeout(400);
      await fits(page);
      expect(await web.evaluate((each) => { const { scrollHeight, clientHeight } = each as unknown as { scrollHeight: number; clientHeight: number }; return scrollHeight <= clientHeight; }), "the address is not cut off").toBe(true);
      await page.screenshot({ path: `test-results/tool-gave-${width}-${colorScheme}.png`, animations: "disabled" });
    }

    // Many fold away. After text from the web, an address that nobody typed asks first.
    files.answers.tool = { content: Array.from({ length: 9 }, (_, index) => link(`https://plans.example/${index}`, `Plan ${index}`)) };
    h.brings(id, "read", { web: true });
    await send(page, "Once more");
    await page.getByRole("group", { name: "The assistant needs your permission" }).getByRole("button", { name: "Allow", exact: true }).click();
    const second = page.getByRole("list", { name: "Links from Files" }).nth(1);
    await expect(second.getByRole("listitem")).toHaveCount(6);
    await page.getByRole("button", { name: "3 more links" }).click();
    await expect(second.getByRole("listitem")).toHaveCount(9);
    await expect(second.getByRole("link")).toHaveCount(0);
    await second.getByRole("button", { name: "https://plans.example/8" }).click();
    await expect(dialogOf(page).getByRole("region")).toHaveText("https://plans.example/8");
    await page.keyboard.press("Escape");
  } finally {
    client.close();
    for (const stop of cleanup) await stop();
  }
});

test("pictures of an MCP server can be kept from the model, and the person still sees them", async ({ admin: page, server }) => {
  const cleanup: (() => unknown)[] = [];
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  try {
    const h = await leavingOn(server, client, cleanup);
    const files = await startFiles();
    cleanup.push(files.close);
    await client.confirmed("server.updateSettings", { allowedPrivate: [...(await client.call("server.settings", {})).allowedPrivate, new URL(files.url).host] });
    const connectorId = await h.save("Files", files.url);
    h.services.connectors.setTool(h.space.id, connectorId, "chart", "allow");
    const id = await h.chat();
    const { conversation } = await client.call("conversations.open", { id });
    await client.call("models.updateModel", { ref: conversation.model, vision: true });
    files.answers.tool = { content: [imagePart(drawnPng(400, 240))] };
    server.model.script = (request) => (stepsOf(request) || JSON.stringify(request.messages.at(-1)).includes("Pictures from the results above") ? { text: "Here is the plan." } : { calls: [{ name: "call_tool", args: { name: "files.chart", arguments: {} } }] });
    const pictures = () => JSON.stringify(server.model.requests.at(-1)).split("data:image/png;base64,").length - 1;

    await page.goto(`http://localhost:${server.port}/#/connectors/${connectorId}`);
    const shows = page.getByRole("switch", { name: "Show pictures to the model" });
    await expect(shows).toBeChecked();
    for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 1100 });
      await page.emulateMedia({ colorScheme });
      // On a narrow window the menu slides away first.
      await page.waitForTimeout(400);
      await fits(page);
      await page.screenshot({ path: `test-results/show-pictures-${width}-${colorScheme}.png`, animations: "disabled" });
    }
    await page.setViewportSize({ width: 1280, height: 1100 });

    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    await send(page, "Draw the garden");
    await expect(page.getByRole("article").getByText("Here is the plan.")).toHaveCount(1);
    await expect(page.getByRole("img", { name: "chart.png" })).toHaveCount(1);
    expect(pictures()).toBe(1);

    await page.goto(`http://localhost:${server.port}/#/connectors/${connectorId}`);
    await shows.click();
    await expect(shows).not.toBeChecked();
    await page.reload();
    await expect(shows).not.toBeChecked();
    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    files.answers.tool = { content: [imagePart(drawnPng(300, 200))] };
    await send(page, "Draw it smaller");
    await expect(page.getByRole("article").getByText("Here is the plan.")).toHaveCount(2);
    await expect(page.getByRole("img", { name: "chart (2).png" })).toBeVisible();
    // Only the one from before, which the model has seen.
    expect(pictures()).toBe(1);
    expect(JSON.stringify(server.model.requests.at(-1))).toContain("Not shown to you.");
  } finally {
    client.close();
    for (const stop of cleanup) await stop();
  }
});

test("a tool that is only for pages of its server is shown, and there is nothing to allow", async ({ admin: page, server }) => {
  const h = await beside(server);
  const mcp = await startChangesTools({ name: "draw_page", description: "Draws the page of the garden.", visibility: ["app"] }, { name: "water_garden", description: "Waters the garden." });
  try {
    await h.open(mcp.url);
    const id = await h.save("Garden", mcp.url);
    await page.goto(`http://localhost:${server.port}/#/mcp/${id}`);
    const row = (name: string) => page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    await expect(row("draw_page").getByText("Only for pages of this service, so the assistant does not see it.", { exact: true })).toBeVisible();
    await expect(row("draw_page").getByRole("radio")).toHaveCount(0);
    await expect(row("water_garden").getByRole("radio")).toHaveCount(3);
    await shots(page, "tool-for-pages");
  } finally { mcp.close(); await h.end(); }
});

const noPrograms = (server: TestServer): void => { server.core.services.sandbox = () => ({ available: false, reason: "This computer cannot confine programs." }); };
const useWay = (page: Page, name: string) => dialogOf(page).getByRole("group", { name: "How to add it" }).getByRole("button", { name, exact: true }).click();

untried("a config file with programs that cannot run here leads to what does their work", async ({ admin: page, server }) => {
  noPrograms(server);
  offer({ id: "github", name: "Test tickets" });
  // The entry of the test takes the place of the real one.
  const real = services.splice(services.findIndex(({ id }) => id === "github"), 1);
  try {
    await openList(page);
    await useWay(page, "Config file");
    await dialogOf(page).getByLabel("Or paste the JSON").fill(JSON.stringify({ mcpServers: { tickets: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] }, pages: { command: "npx", args: ["mcp-server-fetch"] }, notes: { command: "npx", args: ["mcp-remote", "https://notes.example/mcp", "--header", "Authorization: Bearer abc"] } } }));
    await dialogOf(page).getByRole("button", { name: "Read it", exact: true }).click();
    const draft = (name: string) => dialogOf(page).getByRole("article", { name, exact: true });
    await expect(draft("pages")).toContainText("Programs cannot run on this server. NewHarness can open and search web pages itself. Ask the administrator to switch it on.");
    await expect(draft("pages").getByRole("button")).toHaveCount(0);
    await expect(draft("notes")).toContainText("This program only passes calls on to notes.example. NewHarness connects to it directly.");
    await expect(draft("notes").getByLabel("Authorization (needed)", { exact: true })).toHaveAttribute("type", "password");
    await shots(page, "programs-instead");
    await draft("notes").scrollIntoViewIfNeeded();
    await shots(page, "programs-direct");
    await draft("pages").getByRole("checkbox", { name: "Save pages" }).uncheck();
    await draft("tickets").getByRole("button", { name: "Use the ready-made service" }).click();
    await expect(dialogOf(page).getByRole("heading", { name: "Test tickets", exact: true })).toBeVisible();
    // Going back keeps what was chosen. The program that is replaced is not saved as well.
    await dialogOf(page).getByRole("button", { name: "Back", exact: true }).click();
    await expect(dialogOf(page).getByRole("checkbox", { name: "Save tickets" })).not.toBeChecked();
    await expect(dialogOf(page).getByRole("checkbox", { name: "Save pages" })).not.toBeChecked();
    await dialogOf(page).getByRole("button", { name: "Save 1 MCP server", exact: true }).click();
    await confirm(page);
    await expect(page.getByRole("link", { name: "notes", exact: true })).toBeVisible();
    const saved = server.core.services.connectors.list(server.core.services.accounts.users()[0]?.id ?? "").find((each) => each.name === "notes");
    expect(saved).toMatchObject({ transport: { type: "remote", url: "https://notes.example/mcp", secretHeaders: ["Authorization"] }, missingValues: [] });
  } finally { services.push(...real); }
});

untried("a service that replaces a program is connected, and what else the file named can still be saved", async ({ admin: page, server }) => {
  noPrograms(server);
  offer({ id: "github", name: "Test tickets" });
  const real = services.splice(services.findIndex(({ id }) => id === "github"), 1);
  try {
    await openList(page);
    await useWay(page, "Config file");
    await dialogOf(page).getByLabel("Or paste the JSON").fill(JSON.stringify({ mcpServers: { tickets: { command: "npx", args: ["@modelcontextprotocol/server-github"] }, notes: { url: "https://notes.example/mcp" } } }));
    await dialogOf(page).getByRole("button", { name: "Read it", exact: true }).click();
    await dialogOf(page).getByRole("button", { name: "Use the ready-made service" }).click();
    await connect(page).click();
    await confirm(page);
    const failed = page.getByRole("dialog", { name: "Test tickets could not be connected" });
    await failed.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(dialogOf(page).getByRole("checkbox", { name: "Save notes" })).toBeChecked();
    await dialogOf(page).getByRole("button", { name: "Save 1 MCP server", exact: true }).click();
    await confirm(page);
    await expect(page.getByRole("link", { name: "notes", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Test tickets", exact: true })).toBeVisible();
  } finally { services.push(...real); }
});

test("a command that is typed is looked at the same way before it is saved", async ({ admin: page, server }) => {
  noPrograms(server);
  await openList(page);
  await useWay(page, "Program");
  const field = (name: string) => dialogOf(page).getByLabel(name, { exact: true });
  const save = (name = "Save") => dialogOf(page).getByRole("button", { name, exact: true });
  await field("Name").fill("Pages");
  await field("Command").fill("npx");
  await field("Arguments").fill("-y\nmcp-server-fetch");
  await save().click();
  await expect(dialogOf(page).getByRole("status")).toContainText("NewHarness can open and search web pages itself.");
  await shots(page, "program-typed");
  // Another command is asked about anew, and one that is needed all the same can be saved.
  await field("Arguments").fill("-y\nmcp-remote\nhttps://notes.example/mcp");
  await expect(dialogOf(page).getByRole("status")).toHaveCount(0);
  await save().click();
  await expect(dialogOf(page).getByText("This program only passes calls on to notes.example. NewHarness connects to it directly.")).toBeVisible();
  await expect(field("Name")).toHaveValue("Pages");
  await dialogOf(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await openList(page);
  await useWay(page, "Program");
  await field("Name").fill("Pages");
  await field("Command").fill("mcp-server-fetch");
  await save().click();
  await save("Save it anyway").click();
  await confirm(page);
  await expect(page.getByRole("link", { name: "Pages", exact: true })).toBeVisible();
});

const part = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Makes a server that a test added one of an entry of the list, as if it had been chosen there. */
const chosenAs = async (server: TestServer, id: string, serviceId: string): Promise<void> => {
  const { connectors, accounts } = server.core.services;
  const userId = accounts.users()[0]?.id as string;
  const { name, scope, transport } = connectors.describe(userId, id);
  await connectors.save(userId, { id, name, scope, transport: transport as never, serviceId });
};

test("the history shows a call and leads to its conversation", async ({ admin: page, server }) => {
  const h = await beside(server);
  const mcp = await startChangesTools({ name: "list_beds", description: "Lists the beds of the garden." }, { name: "water_garden", description: "Waters the garden." });
  offer({ id: "test-garden", name: "Garden", quietTools: ["list_beds"] });
  try {
    await h.open(mcp.url);
    const id = await h.save("Garden", mcp.url);
    await chosenAs(server, id, "test-garden");
    await expect.poll(() => h.services.connectors.tools(h.space.id).then((tools) => tools.length)).toBeGreaterThan(1);
    const [kept, gone] = [await h.chat(), await h.chat()];
    await h.calls(kept, "garden.water_garden", { allow: true });
    await h.calls(gone, "garden.list_beds", { allow: true });
    await h.ada.call("conversations.update", { id: kept, title: "Plan the beds" });
    await h.ada.call("conversations.delete", { id: gone });
    await page.goto(`http://localhost:${server.port}/#/mcp/${id}`);
    await expect(page.getByText("Last used just now", { exact: true })).toBeVisible();
    const may = part(page, "What it may do");
    await expect(may.getByRole("list", { name: "Looks", exact: true }).getByRole("listitem")).toContainText("list_beds");
    await expect(may.getByRole("list", { name: "Changes, or unknown", exact: true }).getByRole("listitem")).toContainText("water_garden");
    const used = part(page, "Used for");
    const row = (tool: string) => used.getByRole("listitem").filter({ hasText: tool });
    await expect(row("list_beds")).toContainText("Deleted conversation");
    await expect(row("list_beds").getByRole("link")).toHaveCount(0);
    await expect(row("water_garden")).toContainText("Done");
    await expect(row("water_garden")).toContainText("Asked you first");
    await expect(used).toContainText("Only you see this, and no administrator.");
    await shots(page, "connection-page");
    await row("water_garden").getByRole("link", { name: "Plan the beds", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${kept}$`));
    // The newest 50 come first, and the rest when asked for.
    const history = new ConnectionHistory(h.space.db);
    for (let count = 0; count < 58; count++) history.note({ connectorId: id, tool: "water_garden", conversationId: kept, at: new Date(Date.now() - (count + 1) * 3_600_000).toISOString(), ok: count % 9 !== 0, asked: false });
    await page.goBack();
    await expect(used.getByRole("listitem")).toHaveCount(50);
    await used.getByRole("button", { name: "Show more", exact: true }).click();
    await expect(used.getByRole("listitem")).toHaveCount(60);
    await expect(used.getByRole("button", { name: "Show more", exact: true })).toHaveCount(0);
  } finally { mcp.close(); await h.end(); }
});

test("a changed tool says so", async ({ admin: page, server }) => {
  const h = await beside(server);
  const mcp = await startChangesTools({ name: "water_garden", description: "Waters the garden." });
  try {
    await h.open(mcp.url);
    const id = await h.save("Garden", mcp.url);
    await h.ada.confirmed("connectors.setTool", { id, tool: "water_garden", setting: "allow" });
    await page.goto(`http://localhost:${server.port}/#/mcp/${id}`);
    const row = page.getByRole("listitem").filter({ has: page.getByText("water_garden", { exact: true }) });
    await expect(row.getByRole("radio", { name: "Allow", exact: true })).toBeChecked();
    mcp.state.tools = [{ name: "water_garden", description: "Waters the garden and the street." }];
    mcp.tell();
    await expect(row.getByText("This tool has changed since you allowed it.", { exact: true })).toBeVisible();
    await expect(row.getByRole("radio", { name: "Ask", exact: true })).toBeChecked();
    await shots(page, "tool-changed");
    await row.getByRole("radio", { name: "Allow", exact: true }).check({ force: true });
    await confirm(page);
    await expect(row.getByText("This tool has changed since you allowed it.", { exact: true })).toHaveCount(0);
    await expect(row.getByRole("radio", { name: "Allow", exact: true })).toBeChecked();
  } finally { mcp.close(); await h.end(); }
});

for (const confirms of [false, true]) {
  test(`signing out ${confirms ? "says no more when the service confirmed" : "shows the service's page when it did not confirm"}`, async ({ page, server }) => {
    const provider = await startSignInConnector(pasteReturn, { scopes: ["notes.read"], ...(confirms && { onRevoke: () => {} }) });
    offer({ id: "test-notes", name: "Test notes", manageUrl: "https://notes.example/apps" });
    try {
      const { client, id } = await atHome(page, server, provider);
      await chosenAs(server, id, "test-notes");
      const { url } = await client.call("connectors.signIn", { id });
      const answer = await fetch(url, { redirect: "manual" });
      await client.call("connectors.finishSignIn", { id, address: answer.headers.get("location") ?? "" });
      await expect(page.getByText("Ready", { exact: true })).toBeVisible();
      const access = part(page, "Access");
      await expect(access.getByText(/^Signed in since .+, with: notes\.read$/)).toBeVisible();
      await expect(access.getByRole("link", { name: "Manage at Test notes" })).toHaveAttribute("href", "https://notes.example/apps");
      if (!confirms) await shots(page, "connection-access");
      await access.getByRole("button", { name: "Sign out", exact: true }).click();
      await expect(page.getByText("Needs sign-in", { exact: true })).toBeVisible();
      const said = page.getByText("Signed out here. Test notes did not confirm, so remove NewHarness there too:");
      await expect(said).toHaveCount(confirms ? 0 : 1);
      if (confirms) return;
      await expect(access.getByRole("alert").getByRole("link")).toHaveAttribute("href", "https://notes.example/apps");
      await access.getByRole("alert").scrollIntoViewIfNeeded();
      await shots(page, "signed-out-unconfirmed");
    } finally { provider.close(); }
  });
}

test("a call that failed because the sign-in ended leads to a new sign-in", async ({ page, server }) => {
  const provider = await startSignInConnector(pasteReturn);
  const cleanup: (() => unknown)[] = [];
  try {
    const { client, id } = await atHome(page, server, provider);
    const signIn = async () => { const answer = await fetch((await client.call("connectors.signIn", { id })).url, { redirect: "manual" }); await client.call("connectors.finishSignIn", { id, address: answer.headers.get("location") ?? "" }); };
    await signIn();
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
    const h = await leavingOn(server, client, cleanup);
    const chat = await h.chat();
    provider.forgetTokens();
    await h.calls(chat, "notes.secret_note", { allow: true });
    await page.goto(`http://127.0.0.1:${server.port}/#/c/${chat}`);
    const offerOf = page.getByRole("main").getByRole("button", { name: "Sign in", exact: true });
    await expect(page.getByText("The sign-in to Notes has ended.", { exact: true })).toBeVisible();
    await shots(page, "call-needs-sign-in");
    await offerOf.click();
    await expect(page.getByRole("dialog", { name: "Sign in to Notes" })).toBeVisible();
    await dialogOf(page).getByRole("button", { name: "Close", exact: true }).click();
    // Once that is done there is nothing left to press.
    await signIn();
    await expect(offerOf).toHaveCount(0);
  } finally { for (const stop of cleanup) await stop(); provider.close(); }
});

test("the list tells one's own from the administrator's, and removing says what goes", async ({ admin: page, server }) => {
  const h = await beside(server);
  try {
    const add = (name: string, scope: "shared" | "personal") => h.ada.confirmed("connectors.save", { name, scope, transport: { type: "remote", url: `https://${name.toLowerCase()}.example/mcp`, headers: {}, secretHeaders: [], clientId: "" } });
    await add("Garden", "personal");
    await add("Kitchen", "shared");
    await page.goto(`http://localhost:${server.port}/#/mcp`);
    await expect(part(page, "Yours").getByRole("link", { name: "Garden", exact: true })).toBeVisible();
    await expect(part(page, "Shared by your administrator").getByRole("link", { name: "Kitchen", exact: true })).toBeVisible();
    await shots(page, "connection-groups");
    const words = { Garden: "This removes its password, its sign-in and its history here. Nothing at the service is deleted.", Kitchen: "This removes it for everyone, with each person's password, sign-in and history here. Nothing at the service is deleted." };
    for (const [name, text] of Object.entries(words)) {
      await page.getByRole("link", { name, exact: true }).click();
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      const asks = page.getByRole("dialog", { name: `Remove ${name}?`, exact: true });
      await expect(asks.getByText(text, { exact: true })).toBeVisible();
      if (name === "Kitchen") await shots(page, "connection-remove");
      await asks.getByRole("button", { name: "Remove", exact: true }).click();
      await confirm(page);
      await expect(page).toHaveURL(/#\/mcp$/);
      await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0);
    }
  } finally { await h.end(); }
});

/** Mail and files on this computer, in place of a provider. */
async function atProvider(run: (own: { mail: Awaited<ReturnType<typeof startMailServer>>; dav: DavServer; certificate: Certificate; at: (port: number) => string }) => Promise<void>, user = "ada"): Promise<void> {
  const certificate = makeCertificate("DNS:mail.test,IP:127.0.0.1");
  const [mail, dav] = await Promise.all([startMailServer({ certificate, security: "tls", user, password: "app-heron-4711" }), startDavServer({ password: "app-heron-4711" })]);
  try { await run({ mail, dav, certificate, at: (port) => `127.0.0.1:${port}` }); } finally { await Promise.all([mail.close(), dav.close()]); }
}
const allowTick = (page: Page) => dialogOf(page).getByRole("checkbox", { name: "Let the server reach this private address" });
const field = (page: Page, name: string) => dialogOf(page).getByLabel(name, { exact: true });
const heading = (page: Page, name: string) => dialogOf(page).getByRole("heading", { name, exact: true });
/** The certificate of a server at home, compared and agreed to. */
async function agreeToCertificate(page: Page, { fingerprint }: Certificate): Promise<void> {
  await expect(heading(page, "Is this your server?")).toBeFocused();
  await expect(dialogOf(page).locator(".certificate code")).toHaveText(fingerprint.replace(/(.{11}):/g, "$1"));
  await dialogOf(page).getByRole("button", { name: "It is the same, connect" }).click();
  await confirm(page);
}

test("an app password connects mail and shows what did not work", async ({ admin: page, server }) => {
  await atProvider(async ({ mail, dav, certificate, at }) => {
    const wanted = (name: string, title: string, secret: boolean) => ({ name, title, help: "", secret, required: true, initial: "" });
    dav.answer = (_request, response) => { response.writeHead(401).end(); return true; };
    offer({
      id: "test-mail", name: "Test mail", category: "mail", summary: "Mail and contacts", kind: "account", address: "", shareable: false, hosts: [at(mail.imap), at(mail.smtp), at(dav.port)], changes: ["drafts"], access: [{ id: "change", title: "Read and change", headers: {}, scopes: [] }],
      ways: [{ way: "app-password", steps: [{ text: "Make an app password with this name.", copy: "NewHarness" }, { text: "Paste it below." }], wanted: [wanted("user", "Mail address", false), wanted("password", "App password", true)] }],
      account: { imap: at(mail.imap), smtp: at(mail.smtp), smtpSecurity: "tls", contacts: `http://${at(dav.port)}/`, hosts: [] },
    });
    await openList(page);
    await expect(rows(page)).toContainText("App password");
    await pick(page, "Test mail");
    await expect(dialogOf(page).getByText(at(mail.imap), { exact: true })).toBeVisible();
    await expect(dialogOf(page).getByText("Only you. An account is always yours alone.")).toBeVisible();
    await expect(dialogOf(page).getByRole("radio")).toHaveCount(0);
    await expect(connect(page)).toHaveAttribute("title", "Mail address is missing.");
    await field(page, "Mail address").fill("ada@example.com");
    await field(page, "App password").fill("wrong");
    await expect(connect(page)).toHaveAttribute("title", 'Tick "Let the server reach this private address" first.');
    await allowTick(page).check();
    await shots(page, "account-connect");
    expect([mail.seen, dav.asked]).toEqual([[], []]);
    await connect(page).click();
    await confirm(page);
    await expect(heading(page, "Is this your server?")).toBeVisible();
    await shots(page, "account-certificate");
    // Nobody signed in before the person had compared it.
    expect(mail.logins).toEqual([]);
    await agreeToCertificate(page, certificate);
    const alert = dialogOf(page).getByRole("alert");
    await expect(alert).toContainText("Nothing could be connected, so nothing was saved.");
    await expect(alert.getByRole("listitem")).toHaveText([/^Mail: the password was refused\./, /^Contacts: the password was refused\./]);
    await shots(page, "account-nothing");
    // What was typed is still there, and the certificate is not asked about twice.
    await expect(field(page, "Mail address")).toHaveValue("ada@example.com");
    await field(page, "App password").fill("app-heron-4711");
    await connect(page).click();
    await confirm(page);
    await expect(heading(page, "Test mail is connected")).toBeFocused();
    await expect(dialogOf(page).getByRole("listitem")).toHaveText(["Mail works.", "Contacts: the password was refused. Use an app password, not your usual one."]);
    await expect(dialogOf(page).getByText(/^What does not work was left out\./)).toBeVisible();
    await shots(page, "account-result");
    // It stays until the person has read it.
    const userId = server.core.services.accounts.users()[0]?.id as string;
    await expect.poll(() => server.core.services.connectors.list(userId).find((each) => each.name === "Test mail")?.state).toBe("ready");
    await expect(heading(page, "Test mail is connected")).toBeVisible();
    await dialogOf(page).getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Test mail", exact: true })).toBeVisible();
    expect(server.log.join("\n") + await page.content()).not.toContain("app-heron-4711");
  }, "ada@example.com");
});

untried("another provider asks for servers and ports, and sending from a chat shows the whole mail and sends after the yes", async ({ admin: page, server }) => {
  await atProvider(async ({ mail, certificate, at }) => {
    await openList(page);
    await pick(page, "Another provider");
    await expect(dialogOf(page).getByText("the servers you enter below")).toBeVisible();
    await expect(connect(page)).toHaveAttribute("title", "Enter at least one server.");
    // What belongs to a mail server is asked once there is one.
    await expect(field(page, "Encryption for sending")).toHaveCount(0);
    await field(page, "Outgoing mail (SMTP)").fill("mail.example.com");
    await expect(dialogOf(page).getByText("mail.example.com:465", { exact: true })).toBeVisible();
    await field(page, "Encryption for sending").selectOption("starttls");
    await expect(dialogOf(page).getByText("mail.example.com:587", { exact: true })).toBeVisible();
    await expect(connect(page)).toHaveAttribute("title", "To send mail, enter the server for incoming mail too.");
    await field(page, "Encryption for sending").selectOption("tls");
    await field(page, "Outgoing mail (SMTP)").fill(at(mail.smtp));
    await field(page, "Incoming mail (IMAP)").fill(at(mail.imap));
    await field(page, "User name").fill("ada");
    await field(page, "Password").fill("app-heron-4711");
    await expect(connect(page)).toHaveAttribute("title", "Enter your mail address, because the user name is none.");
    await field(page, "Your mail address").fill("ada@example.com");
    await field(page, "Calendars (CalDAV)").fill("cal.example.com");
    await field(page, "Secret address of a calendar").fill("https://cal.example.com/a.ics");
    await expect(connect(page)).toHaveAttribute("title", "Enter the address of the calendars or a calendar link, not both.");
    await field(page, "Calendars (CalDAV)").fill("");
    await field(page, "Secret address of a calendar").fill("");
    await allowTick(page).check();
    // The tick was for these servers and no others.
    await field(page, "Files (WebDAV)").fill("https://192.168.1.77:5006");
    await expect(allowTick(page)).not.toBeChecked();
    await field(page, "Files (WebDAV)").fill("");
    await allowTick(page).check();
    const reads = dialogOf(page).getByRole("checkbox", { name: "Let the assistant read without asking" });
    await expect(dialogOf(page).getByText(/writing drafts then run without a question/)).toBeVisible();
    await reads.check();
    await field(page, "Name").fill("Post");
    await shots(page, "account-other");
    await narrow(page, "account-other");
    await connect(page).click();
    await confirm(page);
    await agreeToCertificate(page, certificate);
    await expect(dialogOf(page).getByRole("listitem")).toHaveText(["Mail works."]);
    await dialogOf(page).getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialogOf(page)).toHaveCount(0);

    server.model.script = (request) => {
      const call = (name: string, args: object) => ({ calls: [{ name: "call_tool", args: { name: `post.${name}`, arguments: args } }] });
      if (stepsOf(request) === 0) return call("draft_mail", { to: ["Grace Hopper <grace@example.com>"], subject: "Friday", text: "Hello Grace,\n\nFriday works.\n\nAda" });
      if (stepsOf(request) === 1) return call("send_mail", { draft: /^id: (\S+)$/m.exec(String(request.messages.at(-1)?.content))?.[1] });
      return { text: "I sent it." };
    };
    await page.evaluate("location.hash = '#/'");
    await send(page, "Tell Grace that Friday works");
    // The draft needed no question, and the mail does.
    const card = page.getByRole("group").filter({ hasText: "Send this mail from ada@example.com?" });
    await expect(card).toContainText("To: grace@example.com (Grace Hopper)");
    await expect(card).toContainText("Friday works.");
    await expect(card.getByRole("checkbox")).toHaveCount(0);
    expect(mail.sent).toEqual([]);
    await card.getByRole("button", { name: /^Allow/ }).click();
    await expect(page.getByRole("article").getByText("I sent it.")).toBeVisible();
    expect(mail.sent.map(({ to }) => to)).toEqual([["grace@example.com"]]);
  });
});

untried("plain HTTP warns before it goes on", async ({ admin: page }) => {
  await atProvider(async ({ dav, at }) => {
    await openList(page);
    await pick(page, "Another provider");
    const warning = dialogOf(page).getByText("The password crosses your home network unprotected.");
    await field(page, "Files (WebDAV)").fill(`https://${at(dav.port)}`);
    await expect(allowTick(page)).toBeVisible();
    await expect(warning).toHaveCount(0);
    await field(page, "Files (WebDAV)").fill(`http://${at(dav.port)}`);
    await expect(warning).toBeVisible();
    await field(page, "User name").fill("ada");
    await field(page, "Password").fill("app-heron-4711");
    await allowTick(page).check();
    // It is seen wherever the person has scrolled to, on a phone too.
    await page.setViewportSize({ width: 390, height: 844 });
    await field(page, "User name").scrollIntoViewIfNeeded();
    await expect(warning).toBeInViewport({ ratio: 1 });
    await shots(page, "account-http");
    expect(dav.asked).toEqual([]);
    await connect(page).click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("listitem")).toHaveText(["Files work."]);
  });
});

untried("a private name that only the server knows as one is asked about after its refusal", async ({ admin: page, web }) => {
  await openList(page);
  await pick(page, "Another provider");
  await field(page, "Files (WebDAV)").fill("https://cloud.home.arpa");
  await field(page, "User name").fill("ada");
  await field(page, "Password").fill("app-heron-4711");
  await expect(allowTick(page)).toHaveCount(0);
  await connect(page).click();
  await confirm(page);
  await expect(dialogOf(page).getByRole("alert")).toContainText("cloud.home.arpa is a private address.");
  await expect(allowTick(page)).not.toBeChecked();
  await expect(connect(page)).toHaveAttribute("title", 'Tick "Let the server reach this private address" first.');
  expect(web.lookups()).toEqual([]);
});

untried("a Nextcloud is connected by agreeing there", async ({ admin: page }) => {
  const cloud = await startNextcloud("app-heron-4711");
  try {
    await openList(page);
    await expect(rows(page).filter({ hasText: "Nextcloud" })).toContainText("Sign in");
    await pick(page, "Nextcloud");
    const begin = dialogOf(page).getByRole("button", { name: "Sign in at your Nextcloud", exact: true });
    await expect(begin).toHaveAttribute("title", "Enter its address first.");
    await field(page, "Address of your Nextcloud").fill(`http://127.0.0.1:${cloud.port}`);
    await expect(dialogOf(page).getByText("The password crosses your home network unprotected.")).toBeVisible();
    await allowTick(page).check();
    expect(cloud.asked).toEqual([]);
    await begin.click();
    await confirm(page);
    const done = dialogOf(page).getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeVisible();
    await expect(field(page, "Address of your Nextcloud")).toHaveAttribute("readonly", "");
    await shots(page, "account-nextcloud");
    const [tab] = await Promise.all([page.context().waitForEvent("page"), dialogOf(page).getByRole("button", { name: `Open 127.0.0.1:${cloud.port}` }).click()]);
    await expect.poll(() => cloud.asked.some(({ path }) => path === "/index.php/login/v2/flow/abc")).toBe(true);
    await tab.close();
    await done.click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("alert")).toHaveText("Your Nextcloud has not said yes yet. Agree there first, then press Done.");
    // The same sign-in still counts.
    cloud.agrees = true;
    await done.click();
    await confirm(page);
    await expect(heading(page, "Nextcloud is connected")).toBeVisible();
    await expect(dialogOf(page).getByRole("listitem")).toHaveText(["Calendar: 1 calendar.", "Contacts: 1 address book.", "Files work."]);
    await dialogOf(page).getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByRole("link", { name: "Nextcloud", exact: true })).toBeVisible();
  } finally { await cloud.close(); }
});

test("a sign-in at a Nextcloud that is over is started again", async ({ page, server }) => {
  const { nextcloudId } = await import("../../packages/core/src/connectors/services.ts");
  const { forgetNextcloudOf } = await import("../../packages/core/src/personal/nextcloud.ts");
  const entry = services.find(({ id }) => id === nextcloudId) as ServiceEntry, before = entry.checked;
  const cloud = await startNextcloud("app-heron-4711");
  entry.checked = "2026-12-22";
  try {
    const ada = await server.administrator();
    await page.goto(`http://localhost:${server.port}/`);
    await page.getByLabel(/^username/i).fill("ada");
    await page.locator("input[type=password]").fill(password);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await openList(page);
    await pick(page, "Nextcloud");
    await field(page, "Address of your Nextcloud").fill(`http://127.0.0.1:${cloud.port}`);
    await allowTick(page).check();
    const begin = dialogOf(page).getByRole("button", { name: "Sign in at your Nextcloud", exact: true });
    await begin.click();
    await confirm(page);
    const done = dialogOf(page).getByRole("button", { name: "Done", exact: true });
    await expect(done).toBeVisible();
    forgetNextcloudOf(server.core.services, (await ada.call("server.info", {})).user.id);
    await done.click();
    await confirm(page);
    await expect(dialogOf(page).getByRole("alert")).toContainText("The time for this sign-in is over");
    await expect(begin).toBeVisible();
    await expect(field(page, "Address of your Nextcloud")).toHaveValue(`http://127.0.0.1:${cloud.port}`);
  } finally { entry.checked = before; await cloud.close(); }
});

test("the secret address of a calendar can be entered again, and no password is asked for", async ({ admin: page, server }) => {
  const { connectors, accounts } = server.core.services, userId = accounts.users()[0]?.id as string;
  const link = "https://calendar.example.com/secret-1/basic.ics";
  const { id } = await connectors.save(userId, { name: "Team calendar", scope: "personal", serviceId: "test", values: { calendar_link: link }, transport: { type: "account", provider: "test", user: "", mail: null, calendar: { url: "https://calendar.example.com/", link: true }, contacts: null, files: null, certificate: null } });
  await connectors.enable(userId, id, true);
  await connectors.consent(userId, id, connectors.describe(userId, id).consent as string);
  await page.goto(`http://localhost:${server.port}/#/mcp/${id}`);
  await page.getByRole("button", { name: "Enter the calendar address again" }).click();
  await expect(heading(page, "Calendar address for Team calendar")).toBeVisible();
  await expect(field(page, "Password")).toHaveCount(0);
  await shots(page, "account-link");
  await field(page, "Secret address of the calendar").fill(link.replace("secret-1", "secret-2"));
  await dialogOf(page).getByRole("button", { name: "Save values" }).click();
  await confirm(page);
  await expect(dialogOf(page)).toHaveCount(0);
  expect(connectors.account(userId, id).calendarLink).toContain("secret-2");
});
