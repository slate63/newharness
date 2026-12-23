import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import { StartDraft } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { FakeGitHost } from "../fixtures/git-host.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, password, test } from "./helpers.ts";
import { fits } from "./making.ts";

const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const making = (page: Page) => dialog(page, "New start");
const part = (page: Page) => page.getByRole("region", { name: "Starts", exact: true });
const row = (page: Page, name: string) => part(page).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
const confirm = async (page: Page) => { const asked = dialog(page, "Enter your password"); await asked.getByLabel("Password").fill(password); await page.keyboard.press("Enter"); await expect(asked).toHaveCount(0); };
const save = (page: Page) => making(page).getByRole("button", { name: "Save", exact: true });

async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}
async function open(page: Page, server: TestServer): Promise<void> {
  await page.goto(`http://localhost:${server.port}/#/jobs`);
  await expect(part(page)).toBeVisible();
}
async function begin(page: Page, name: string, when: string): Promise<void> {
  await part(page).getByRole("button", { name: "New start" }).click();
  await making(page).getByLabel("Name", { exact: true }).fill(name);
  await making(page).getByLabel("When", { exact: true }).selectOption({ label: when });
}
/** At both widths and in both colours. Nothing may stick out at the side. */
async function pictures(page: Page, info: TestInfo, name: string): Promise<void> {
  for (const width of [390, 1280]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    if (width === 390) await expect(page.getByRole("button", { name: "Close the menu" })).toBeHidden();
    await fits(page);
    await page.screenshot({ path: info.outputPath(`${name}-${width}-${colorScheme}.png`), animations: "disabled" });
    const scrolled = page.locator("dialog[open]").last();
    if (await scrolled.count() && await scrolled.evaluate((each) => each.scrollHeight > each.clientHeight)) {
      await scrolled.evaluate((each) => { each.scrollTop = each.scrollHeight; });
      await page.screenshot({ path: info.outputPath(`${name}-end-${width}-${colorScheme}.png`), animations: "disabled" });
      await scrolled.evaluate((each) => { each.scrollTop = 0; });
    }
  }
}

test("a daily chat is made, run by hand, and its history shows finished", async ({ admin: page, server, script }, info) => {
  script(() => ({ text: "Rain in the morning." }));
  await open(page, server);
  await expect(part(page)).toContainText("Nothing starts by itself yet.");
  await begin(page, "Morning news", "At certain times");
  const form = making(page);
  await expect(form.getByRole("radio", { name: /^Chat/ })).toBeChecked();
  await expect(save(page)).toHaveAttribute("aria-description", "Say what should be done.");
  await form.getByLabel("How often").selectOption({ label: "Every day" });
  await form.getByLabel("Time", { exact: true }).fill("07:00");
  await form.getByLabel("Task", { exact: true }).fill("What is new?");
  await expect(form.getByLabel("When something needs a yes")).toHaveValue("wait");
  await pictures(page, info, "new");
  await save(page).click();
  await expect(form).toHaveCount(0);

  const news = row(page, "Morning news");
  await expect(news).toContainText("Every day at 07:00");
  await expect(news).toContainText("Has not run yet");
  await expect(news.getByRole("switch", { name: "Use Morning news" })).toBeChecked();
  await news.getByRole("button", { name: "Run now: Morning news" }).click();
  await expect(news).toContainText(/Last: finished, Today/);
  await news.getByRole("button", { name: "History: Morning news" }).click();
  const history = dialog(page, "History of Morning news");
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(history.getByRole("listitem")).toContainText("finished");
  await pictures(page, info, "history");
  await history.getByRole("link", { name: "Open what it did" }).click();
  await expect(page.getByRole("article").getByText("Rain in the morning.")).toBeVisible();
  await expect(history).toHaveCount(0);

  await open(page, server);
  await news.getByRole("switch").click();
  await expect(news).toContainText("Switched off");
  await news.getByRole("button", { name: "Edit: Morning news" }).click();
  const editing = dialog(page, "Edit Morning news");
  await expect(editing.getByLabel("Task", { exact: true })).toHaveValue("What is new?");
  await expect(editing.getByRole("switch", { name: "Switched on" })).not.toBeChecked();
  await editing.getByLabel("Name", { exact: true }).fill("Evening news");
  await editing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(page, "Evening news")).toContainText("Switched off");
  await row(page, "Evening news").getByRole("button", { name: "More for Evening news" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog(page, "Delete this start?").getByRole("button", { name: "Delete" }).click();
  await expect(part(page)).toContainText("Nothing starts by itself yet.");
});

test("a new address shows the secret once and not after a reload", async ({ admin: page, server }, info) => {
  await open(page, server);
  await begin(page, "Nightly build", "When another program calls");
  await making(page).getByRole("radio", { name: /^Only tell me/ }).check();
  await save(page).click();
  await expect(making(page)).toHaveCount(0);
  await confirm(page);
  const shown = dialog(page, "Address of Nightly build");
  await expect(shown).toContainText("Copy both now. The secret is not shown again.");
  await expect(shown).toContainText("Only programs in your own network can call this. For a repository on the internet choose Something new in a repository.");
  const [address = "", secret = "", line = ""] = await shown.locator("code").allTextContents();
  expect(address).toMatch(/\/api\/start\/[\w-]{22}$/);
  expect(secret).toMatch(/^st_[\w-]{43}$/);
  expect(line).toContain(`Bearer ${secret}`);
  await pictures(page, info, "secret");

  // What was shown works.
  const { port } = server;
  const called = await fetch(`http://localhost:${port}${new URL(address).pathname}`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: "Built." });
  expect(called.status).toBe(202);
  await shown.getByRole("button", { name: "I have both" }).click();
  const build = row(page, "Nightly build");
  await expect(build).toContainText("Last: finished");
  await page.reload();
  await expect(build).toBeVisible();
  await expect(page.getByText(secret)).toHaveCount(0);
  await build.getByRole("button", { name: "History: Nightly build" }).click();
  await dialog(page, "History of Nightly build").getByText("What started it", { exact: true }).click();
  await expect(dialog(page, "History of Nightly build")).toContainText("Built.");
  await page.keyboard.press("Escape");
  await build.getByRole("button", { name: "Edit: Nightly build" }).click();
  const editing = dialog(page, "Edit Nightly build");
  await expect(editing).toContainText(address);
  await expect(editing).not.toContainText(secret);
  await editing.getByLabel("Who calls").selectOption({ label: "A program that signs as Standard Webhooks" });
  await editing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editing).toHaveCount(0);

  // Another secret ends the first, and is written the way the caller wants it.
  await build.getByRole("button", { name: "More for Nightly build" }).click();
  await page.getByRole("menuitem", { name: "New secret" }).click();
  await dialog(page, "Make a new secret?").getByRole("button", { name: "New secret" }).click();
  await confirm(page);
  const signing = await shown.locator("code").nth(1).textContent() ?? "";
  expect(signing).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
  const time = String(Math.floor(Date.now() / 1000)), signature = createHmac("sha256", Buffer.from(signing.slice(6), "base64")).update(`one.${time}.{}`).digest("base64");
  const call = (given: string) => fetch(`http://localhost:${port}${new URL(address).pathname}`, { method: "POST", headers: { "webhook-id": "one", "webhook-timestamp": time, "webhook-signature": given }, body: "{}" });
  expect((await call(`v1,${signature}`)).status).toBe(202);
  await shown.getByRole("button", { name: "Close" }).click();
});

test("a start whose secret was not made says so, and GitLab gets a secret token", async ({ admin: page, server }) => {
  await open(page, server);
  await begin(page, "Merges", "When another program calls");
  await making(page).getByLabel("Who calls").selectOption({ label: "GitLab" });
  await making(page).getByRole("radio", { name: /^Only tell me/ }).check();
  await save(page).click();
  await dialog(page, "Enter your password").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Saved. Nobody can call it before it has a secret.")).toBeVisible();
  await row(page, "Merges").getByRole("button", { name: "More for Merges" }).click();
  await page.getByRole("menuitem", { name: "New secret" }).click();
  await dialog(page, "Make a new secret?").getByRole("button", { name: "New secret" }).click();
  await confirm(page);
  await expect(dialog(page, "Address of Merges").getByText("Secret token", { exact: true })).toBeVisible();
});

test("choosing content from outside sets When something needs a yes to refuse", async ({ admin: page, server }, info) => {
  const ada = await client(server);
  await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  await open(page, server);
  await begin(page, "Papers", "At certain times");
  const form = making(page), asked = form.getByLabel("When something needs a yes"), when = form.getByLabel("When", { exact: true });
  await form.getByRole("radio", { name: /^Agent work/ }).check();
  await form.getByRole("radio", { name: /^Accept edits/i }).check();
  await expect(asked).toHaveValue("wait");
  for (const kind of ["When another program calls", "Something new in a feed", "Something new in a repository", "New mail", "Files changed"]) {
    await when.selectOption({ label: "Once" });
    await expect(asked).toHaveValue("wait");
    await when.selectOption({ label: kind });
    await expect(asked).toHaveValue("refuse");
  }
  // Without a copy of its own it cannot change files unasked.
  await expect(form.getByRole("radio", { name: /^Accept edits/i })).toHaveCount(0);
  await expect(form).toContainText("only in a copy of its own, which this server cannot make yet");
  await expect(form).toContainText("Here only what you change in NewHarness yourself counts");
  await form.getByLabel("Which files").fill("*.pdf");
  await form.getByLabel("Task", { exact: true }).fill("Sort it");
  await pictures(page, info, "files");
  await save(page).click();
  await expect(form).toHaveCount(0);
  await expect(row(page, "Papers")).toContainText("Files changed in Shop, *.pdf");
  expect((await ada.call("starts.list", {}))[0]).toMatchObject({ whenAsked: "refuse", when: { kind: "files", pattern: "*.pdf", settleSeconds: 30 }, does: { kind: "agent", mode: "ask", hosts: true } });
});

test("auto-run asks for the password", async ({ admin: page, server }) => {
  const ada = await client(server);
  await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  await open(page, server);
  await begin(page, "Tidy up", "At certain times");
  await making(page).getByRole("radio", { name: /^Agent work/ }).check();
  await making(page).getByRole("radio", { name: /^Auto-run/i }).check();
  await making(page).getByLabel("Task", { exact: true }).fill("Tidy");
  await save(page).click();
  await expect(dialog(page, "Enter your password")).toBeVisible();
  expect(await ada.call("starts.list", {})).toEqual([]);
  await confirm(page);
  await expect(row(page, "Tidy up")).toContainText("Shop");
  expect((await ada.call("starts.list", {}))[0]?.does).toMatchObject({ kind: "agent", mode: "auto-run", limits: { turns: 200, minutes: 240 } });
});

test("the box for the web says that searching needs a yes for New mail, Files changed and a repository on a saved git host, and names Brave Search for a feed and for a repository on another host", async ({ admin: page, server }, info) => {
  const { services } = server.core, ada = await client(server);
  const host = await new FakeGitHost("forgejo").listen();
  Object.assign(host, { tokens: ["kingfisher"], instead: ({ path }: { path: string }) => (path === "/api/v1/user" ? { headers: { "content-type": "application/json" }, body: '{"login":"ada-at-host"}' } : undefined) });
  writeServerSettings(services.db, { allowedPrivate: [...services.settings().allowedPrivate, "127.0.0.1"] });
  await services.network.apply();
  await ada.confirmed("gitHosts.save", { address: host.address, token: "kingfisher" });
  await ada.confirmed("web.saveSettings", { provider: "brave", key: "a-key" });
  const userId = services.accounts.users()[0]?.id as string;
  await services.connectors.save(userId, { name: "Mail at home", scope: "personal", serviceId: "test", transport: { type: "account", provider: "test", user: "ada", mail: { imap: "imap.example.com:993", smtp: null, smtpSecurity: "tls", from: "ada@example.com" }, calendar: null, contacts: null, files: null, certificate: null } });
  const sent: unknown[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => { const { method, params } = JSON.parse(String(payload)) as { method?: string; params?: { start?: unknown } }; if (method === "starts.save") sent.push(params?.start); }));
  await open(page, server);
  await page.reload();
  await begin(page, "Shop", "New mail");
  const form = making(page), when = form.getByLabel("When", { exact: true });
  const asks = "What starts it is private, so searching needs your yes.", names = "Its search words go to Brave Search without asking you.";
  const says = async (text: string, not: string): Promise<void> => { await expect(form).toContainText(text); await expect(form).not.toContainText(not); };
  await says(asks, names);
  await when.selectOption({ label: "Files changed" });
  await says(asks, names);
  await when.selectOption({ label: "Something new in a feed" });
  await says(names, asks);
  await when.selectOption({ label: "Something new in a repository" });
  await form.getByLabel("Address of the repository").fill("https://github.com/acme/shop");
  await says(names, asks);
  const own = form.getByText("If the work pushes to this repository, it can start itself again and again.");
  await expect(own).toHaveCount(0);
  await form.getByLabel("Address of the repository").fill("https://gitlab.com/acme/shop");
  await expect(own).toBeVisible();
  await pictures(page, info, "gitlab");
  await form.getByLabel("Address of the repository").fill("https://github.com/acme/shop");
  await expect(form.getByLabel("Minutes between two looks")).toHaveValue("15");
  await form.getByLabel("Address of the repository").fill(`${host.address}/acme/shop`);
  await says(asks, names);
  await expect(form).toContainText("Forgejo does not tell of failed runs.");
  await expect(form.getByRole("checkbox", { name: "Failed runs" })).toBeDisabled();
  await form.getByRole("checkbox", { name: "Releases" }).check();
  await form.getByLabel("Branch").fill("main");
  await form.getByLabel("Task", { exact: true }).fill("Look at it");
  await form.getByRole("switch", { name: "Let it use the web" }).click();
  await pictures(page, info, "repository");

  // Whether the server can watch these is another matter. What is sent is what the protocol defines.
  const last = async (count: number) => { await expect.poll(() => sent.length).toBe(count); return StartDraft.strict().parse(sent.at(-1)); };
  await save(page).click();
  expect((await last(1)).when).toEqual({ kind: "git", repository: `${host.address}/acme/shop`, what: ["issues", "releases"], branch: "main", everyMinutes: 15 });
  await open(page, server);
  await page.reload();
  await begin(page, "Bills", "New mail");
  await form.getByLabel("Account", { exact: true }).selectOption({ label: "Mail at home" });
  await form.getByLabel("Only from").fill("shop@example.com");
  await form.getByLabel("Task", { exact: true }).fill("File the bill");
  await pictures(page, info, "mail");
  await save(page).click();
  expect((await last(2)).when).toMatchObject({ kind: "mail", folder: "INBOX", from: "shop@example.com", subject: null, everyMinutes: 15 });
  host.close();
});

test("a tool is named with the password, and the dialog says what that means", async ({ admin: page, server }, info) => {
  const ada = await client(server);
  await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const child = spawn(process.execPath, [join(import.meta.dirname, "../fixtures/mcp/current-http.ts")], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const port = await new Promise<number>((resolve) => { child.stdout.once("data", (line: Buffer) => resolve((JSON.parse(line.toString()) as { port: number }).port)); });
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, `127.0.0.1:${port}`] });
    const { id } = await ada.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: { type: "remote", url: `http://127.0.0.1:${port}/mcp`, headers: {}, secretHeaders: [], clientId: "" } });
    const notes = async () => (await ada.call("connectors.list", {})).find((each) => each.id === id);
    await ada.confirmed("connectors.enable", { id, enabled: true });
    await expect.poll(async () => (await notes())?.state).toBe("needs-consent");
    await ada.confirmed("connectors.consent", { id, consent: (await notes())?.consent as string });
    await expect.poll(async () => (await notes())?.state).toBe("ready");
    await open(page, server);
    await begin(page, "Remember", "At certain times");
    const form = making(page);
    await form.getByText("MCP tools it may use unasked: none").click();
    await form.getByRole("checkbox", { name: "Notes: add" }).check();
    await expect(form).toContainText("After text from the web, or when something private started it, it still needs your yes.");
    await expect(form).not.toContainText("Anyone who can write there");
    await form.getByRole("radio", { name: /^Agent work/ }).check();
    await expect(form).toContainText("It may then get what is in ");
    await form.getByLabel("When", { exact: true }).selectOption({ label: "Something new in a feed" });
    await expect(form).toContainText("Anyone who can write there can make this tool run.");
    await form.getByLabel("Address of the feed").fill("https://news.example/feed");
    await form.getByLabel("Task", { exact: true }).fill("Keep it");
    await pictures(page, info, "tools");
    await save(page).click();
    await confirm(page);
    await expect(row(page, "Remember")).toBeVisible();
    expect((await ada.call("starts.list", {}))[0]?.tools).toEqual(["notes.add"]);
  } finally { child.kill(); }
});
