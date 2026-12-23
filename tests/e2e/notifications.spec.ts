import { networkInterfaces } from "node:os";
import type { Page } from "@playwright/test";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

type Shown = { title: string; body: string; tag: string; closed: boolean };

/** Notifications and tones are written down instead of shown and played, and a page counts as hidden when the test says so. */
const pretended = `
  const made = [];
  globalThis.pretended = { hidden: false, shown: [], tones: [], click: (index) => made[index].dispatchEvent(new Event("click")) };
  Object.defineProperty(document, "visibilityState", { get: () => (pretended.hidden ? "hidden" : "visible") });
  document.hasFocus = () => !pretended.hidden;
  globalThis.Notification = class extends EventTarget {
    static permission = "granted";
    static requestPermission = async () => "granted";
    constructor(title, { body = "", tag = "" } = {}) {
      super();
      this.entry = { title, body, tag, closed: false };
      pretended.shown.push(this.entry);
      made.push(this);
    }
    close() { this.entry.closed = true; this.dispatchEvent(new Event("close")); }
  };
  const start = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (...when) { pretended.tones.push(this.frequency.value); start.apply(this, when); };
`;
const hide = (page: Page, hidden = true) => page.evaluate(`
  pretended.hidden = ${hidden};
  document.dispatchEvent(new Event("visibilitychange"));
  dispatchEvent(new Event("${hidden ? "blur" : "focus"}"));
`);
const shown = (page: Page) => page.evaluate("pretended.shown") as Promise<Shown[]>;
const tones = (page: Page) => page.evaluate("pretended.tones") as Promise<number[]>;

const person = ({ core }: TestServer) => {
  const { spaces, accounts, engine, bus } = core.services;
  const space = spaces.get(accounts.users()[0]?.id as string);
  return { space, engine, inUse: () => bus.inUse(space.id).length, looksAt: (id: string) => bus.looksAt(space.id, id) };
};
const tell = (server: TestServer, conversationId: string) => {
  const { space, engine } = person(server);
  engine.notices.tell(space, { kind: "question", conversationId, title: "Kitchen plan", state: "It has a question for you.", text: "Red or blue?" });
};
/** What the server keeps of a reply that nobody looked at. */
const markUnread = (server: TestServer, id: string, unread: boolean) => {
  const { space, engine } = person(server);
  space.storeFor(id).update(id, { unread });
  engine.announce(space, id);
};
const newChat = async (page: Page, server: TestServer): Promise<string> => {
  await send(page, "hi");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await expect.poll(() => person(server).space.conversations.list().length).toBeGreaterThan(0);
  const id = decodeURIComponent(new URL(page.url()).hash.split("/")[2] ?? "");
  // The reply takes no time. A page that left before it said what it shows would leave the chat unread.
  await expect.poll(() => person(server).looksAt(id)).toBe(true);
  return id;
};
const toast = (page: Page) => page.getByRole("status").getByText("Kitchen plan: It has a question for you.");

test.beforeEach(async ({ context }) => context.addInitScript(pretended));

test("two hidden pages of one browser show one notification, and opening the chat takes it back", async ({ admin: page, server, script }) => {
  const { space, inUse, looksAt } = person(server);
  space.updateSettings({ notifications: true });
  await page.reload();
  // For each of its four pieces, because nobody is told of a reply that took less than five seconds.
  script(() => ({ text: "It is **done**.", delayMs: 1800 }));
  await send(page, "Plan the kitchen");
  await expect(page).toHaveURL(/#\/c\//);
  const id = decodeURIComponent(new URL(page.url()).hash.split("/")[2] ?? "");
  const second = await page.context().newPage();
  await second.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(second.getByRole("switch", { name: "Notifications" })).toBeVisible();
  await hide(page);
  await hide(second);
  await expect.poll(inUse).toBe(0);
  const all = async () => [...await shown(page), ...await shown(second)];
  await expect.poll(all, { timeout: 15_000 }).toHaveLength(1);
  expect(await all()).toMatchObject([{ body: "The reply is ready.", tag: id, closed: false }]);
  expect(await page.getByText("The reply is ready.").count() + await second.getByText("The reply is ready.").count()).toBe(0);
  // Looking at it in either page is enough.
  await hide(page, false);
  await expect.poll(() => looksAt(id)).toBe(true);
  await expect.poll(async () => (await all()).map((each) => each.closed)).toEqual([true]);
});

test("a click on the notification opens its chat", async ({ admin: page, server }) => {
  const { space, inUse } = person(server);
  space.updateSettings({ notifications: true });
  await page.reload();
  const id = await newChat(page, server);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await hide(page);
  await expect.poll(inUse).toBe(0);
  tell(server, id);
  await expect.poll(() => shown(page)).toHaveLength(1);
  await page.evaluate("pretended.click(0)");
  await expect(page).toHaveURL(new RegExp(`#/c/${id}$`));
});

test("a page in use shows it itself, and it goes when the chat is opened elsewhere", async ({ admin: page, server }) => {
  const { space, inUse } = person(server);
  space.updateSettings({ notifications: true });
  await page.reload();
  const id = await newChat(page, server);
  const second = await page.context().newPage();
  await second.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(second.getByRole("switch", { name: "Notifications" })).toBeVisible();
  await hide(page);
  await expect.poll(inUse).toBe(1);
  tell(server, id);
  await expect(toast(second)).toBeVisible();
  await expect(toast(page)).toHaveCount(0);
  expect([...await shown(page), ...await shown(second)]).toEqual([]);
  await hide(page, false);
  await expect(toast(second)).toHaveCount(0);
});

test("a hidden page keeps the message until it is seen when notifications are off", async ({ admin: page, server }) => {
  const id = await newChat(page, server);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await hide(page);
  await expect.poll(person(server).inUse).toBe(0);
  tell(server, id);
  await expect(toast(page)).toBeVisible();
  await page.waitForTimeout(6500);
  await expect(toast(page)).toBeVisible();
  expect(await shown(page)).toEqual([]);
  await hide(page, false);
  await expect(toast(page)).toHaveCount(0, { timeout: 8000 });
});

test("the tab counts the chats that were not read yet, without archived ones", async ({ admin: page, server }) => {
  const id = await newChat(page, server);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  const icon = page.locator("link[rel=icon]");
  await expect(page).toHaveTitle("Settings - NewHarness");
  await expect(icon).toHaveAttribute("href", "/icon.svg");
  markUnread(server, id, true);
  await expect(page).toHaveTitle("(1) Settings - NewHarness");
  await expect(icon).toHaveAttribute("href", "/icon-mark.svg");
  expect((await page.request.get(`http://localhost:${server.port}/icon-mark.svg`)).headers()["content-type"]).toContain("image/svg+xml");
  const { space, engine } = person(server);
  space.storeFor(id).update(id, { archived: true });
  engine.announce(space, id);
  await expect(page).toHaveTitle("Settings - NewHarness");
  await expect(icon).toHaveAttribute("href", "/icon.svg");
});

test("nothing of it stays on the page after signing out", async ({ admin: page, server }) => {
  const id = await newChat(page, server);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  markUnread(server, id, true);
  await expect(page).toHaveTitle("(1) Settings - NewHarness");
  await hide(page);
  await expect.poll(person(server).inUse).toBe(0);
  tell(server, id);
  await expect(toast(page)).toBeVisible();
  server.core.services.accounts.endAllSessions(person(server).space.id);
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  await expect(page).toHaveTitle("NewHarness");
  await expect(page.locator("link[rel=icon]")).toHaveAttribute("href", "/icon.svg");
  await expect(page.getByText("Kitchen plan")).toHaveCount(0);
});

test("the settings say what a notification shows, and keep what was chosen", async ({ admin: page, server }) => {
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  const named = (name: string) => page.getByRole("switch", { name });
  await expect(named("Notifications")).toHaveAccessibleDescription("Tells you when a reply is ready or something needs your decision while you are looking elsewhere.");
  await expect(named("Show the beginning of the reply")).toHaveAccessibleDescription("Otherwise a notification only says that there is one.");
  await expect(named("Sound")).toHaveAccessibleDescription("Two short tones while this page is open.");
  await expect(page.getByText("This address has no certificate")).toHaveCount(0);
  for (const name of ["Notifications", "Show the beginning of the reply", "Sound"]) {
    await expect(named(name)).toHaveAttribute("aria-checked", "false");
    await named(name).click();
    await expect(named(name)).toHaveAttribute("aria-checked", "true");
  }
  expect(person(server).space.settings()).toMatchObject({ notifications: true, noticeText: true, sound: true });
});

test("at a home address the page says what browsers do not allow, and the rest works", async ({ page }) => {
  const address = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;
  test.skip(!address, "this machine has no network");
  const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" }, script: () => ({ text: "Hello from the model." }) });
  try {
    await page.goto(`http://${address}:${server.port}/`);
    await page.getByLabel(/setup code/i).fill(server.setupCode());
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeVisible();
    const id = await newChat(page, server);
    await page.goto(`http://${address}:${server.port}/#/settings/general`);
    await expect(page.getByText("This address has no certificate, so browsers do not allow notifications. You still get a mark in the tab, and a sound if you switch it on.")).toBeVisible();
    await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAttribute("aria-disabled", "true");
    await page.getByRole("switch", { name: "Sound" }).click();
    await expect(page.getByRole("switch", { name: "Sound" })).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => person(server).looksAt(id)).toBe(false);
    markUnread(server, id, true);
    tell(server, id);
    await expect(toast(page)).toBeVisible();
    await expect(page).toHaveTitle("(1) Settings - NewHarness");
    await expect.poll(() => tones(page)).toEqual([660, 880]);
    expect(await shown(page)).toEqual([]);
    await page.getByRole("status").getByRole("button", { name: "Open" }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${id}$`));
  } finally { await server.stop(); }
});
