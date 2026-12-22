import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import { startSignInConnector } from "../fixtures/mcp/oauth-http.ts";
import type { TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, test } from "./helpers.ts";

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
