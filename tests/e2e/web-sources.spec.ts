import type { Page } from "@playwright/test";
import { webOf } from "../../packages/core/src/online/web.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeRequest, Script } from "../fixtures/fake-model.ts";
import type { FakeWeb } from "../fixtures/fake-web.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, password, send, testWithWeb as test } from "./helpers.ts";

const evil = "https://evil.example/?d=private%20words";
const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Open this link?" });
const last = (request: FakeRequest) => request.messages.at(-1);
/** The model reads the page the person names, then says this. */
const readsThen = (text: string, address = "http://ferry.example/times"): Script => (request) => (last(request)?.role === "tool" ? { text } : { calls: [{ name: "read", args: { path: address } }] });

async function online(page: Page, server: TestServer, web: FakeWeb) {
  // Tabs that open show a page made here, so that nobody real is asked.
  await page.context().route((url) => url.hostname !== "localhost", (route) => route.fulfill({ contentType: "text/html", body: "<title>elsewhere</title>" }));
  web.site("ferry.example", () => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>Timetable of the harbour ferry</title></head><body><article><h1>Timetable</h1><p>${"The harbour ferry sails every hour. ".repeat(20)}</p><p>A ticket costs 1,250 crowns. It is run by an &lt;b&gt;old&lt;/b&gt; company.</p></article></body></html>` }));
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  await ada.confirmed("web.saveSettings", { pages: true });
  const { services } = server.core, space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const show = (id: string) => page.goto(`http://localhost:${server.port}/#/c/${id}`);
  const chat = async (isOn = true) => { const { id } = await ada.call("conversations.create", { kind: "chat", ...(isOn ? { web: true } : {}) }); await show(id); return id; };
  const found = (id: string, address: string, title: string) => webOf(services).pages.found(space, id, [{ address, title, snippet: "", date: null }], true, "search");
  return { ada, services, space, show, chat, found };
}
/** The person sees the address first, and nothing in the page leads there without that. */
async function asksFirst(page: Page, link: ReturnType<Page["getByRole"]>, address = evil): Promise<void> {
  await expect(link).toHaveAttribute("title", address);
  expect(await page.locator(`[href*="evil.example"], [href*="${address}"]`).count()).toBe(0);
  const tabs = page.context().pages().length;
  await link.click({ button: "middle" });
  await link.click();
  await expect(dialog(page)).toContainText(address);
  expect(page.context().pages()).toHaveLength(tabs);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toBeHidden();
}

test("a number in a reply shows its page and what to look at, and the copied reply names its pages", async ({ admin: page, server, script, web, browserName }) => {
  const { chat, found } = await online(page, server, web);
  if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const id = await chat();
  const text = "It sails every hour [1]. A ticket costs 1,240 crowns [1]. Others say so [2], and more [9].\n\nIn code `[1]` stays, as does items[1].\n\n```\n[1]\n```";
  script(readsThen("The harbour ferry sails every hour [1]."));
  await send(page, "When does the ferry sail? http://ferry.example/times");
  const plain = reply(page).getByRole("button", { name: "Web page 1, Timetable of the harbour ferry", exact: true });
  await expect(plain).toHaveText("1");
  found(id, "http://other.example/", "Other <img src=x> times");
  script(() => ({ text }));
  await send(page, "And what does it cost?");
  const second = reply(page).last();
  const doubted = second.getByRole("button", { name: "Not on this page: 1,240" });
  await expect(doubted).toHaveCount(1);
  await expect(second.getByRole("button", { name: "Web page 1, Timetable of the harbour ferry", exact: true })).toHaveCount(1);
  await expect(second.getByRole("button", { name: "This page was only found, not read" })).toHaveCount(1);
  await expect(second.getByRole("button", { name: "There is no page 9 in this conversation" })).toHaveCount(1);
  await expect(second.locator("code").first()).toHaveText("[1]");
  await expect(second.locator("pre")).toHaveText("[1]");
  await expect(second).toContainText("stays, as does items[1].");
  const list = second.getByRole("list", { name: "Sources" }).getByRole("listitem");
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("F[1] Timetable of the harbour ferry ferry.example");
  await expect(list.last()).toContainText("Other <img src=x> times other.example (only found, not read)");

  // With the keyboard alone, and back to where it was.
  await doubted.first().focus();
  await page.keyboard.press("Enter");
  const box = page.getByRole("dialog", { name: /^Web page 1,/ });
  await expect(box).toContainText("Not on this page: 1,240");
  await expect(box).toContainText("A ticket costs 1,250 crowns.");
  await expect(box.getByRole("link", { name: "Open the page" })).toHaveAttribute("href", "http://ferry.example/times");
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(box).toBeVisible();
    expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
    await page.screenshot({ path: `test-results/web-sources-pictures/source-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // Safari leaves out links unless Option is held.
  const next = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(next);
  await expect(box.getByRole("link", { name: "Open the page" })).toBeFocused();
  await page.keyboard.press(next);
  await page.keyboard.press("Enter");
  const saved = page.getByRole("dialog", { name: "Web page 1", exact: true });
  await expect(saved).toContainText("1,250 crowns");
  await expect(saved.locator("b")).toHaveCount(0);
  await page.screenshot({ path: "test-results/web-sources-pictures/saved.png", animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(saved).toBeHidden();
  await expect(doubted.first()).toBeFocused();

  const tab = page.context().waitForEvent("page");
  await list.first().getByRole("link").click();
  const opened = await tab;
  await opened.waitForLoadState();
  expect([opened.url(), await opened.evaluate("document.referrer"), await opened.evaluate("window.opener")]).toEqual(["http://ferry.example/times", "", null]);
  await opened.close();

  if (browserName === "chromium") {
    await second.getByRole("button", { name: "Copy reply" }).click();
    await expect.poll(() => page.evaluate("navigator.clipboard.readText()")).toBe(`${text}\n\nSources:\n\n[1] Timetable of the harbour ferry, http://ferry.example/times, read on ${new Date().toISOString().slice(0, 10)}`);
  }
});

test("only the number whose own sentence says what its page does not has a mark, and its box names nothing else", async ({ admin: page, server, script, web }) => {
  const { chat, found } = await online(page, server, web);
  const id = await chat();
  script(readsThen("Hello."));
  await send(page, "Look at http://ferry.example/times");
  await expect(reply(page).getByText("Hello.")).toBeVisible();
  found(id, "http://other.example/", "Other times");
  script(() => ({ text: "In code `[1]`:\n\n```\n[1]\n```\n\nIt sails every hour [1]. A ticket costs 1,240 crowns [1].\n\n- It has 88 seats [1], and so says another [2]\n- `x[1]` is run by an old company [1]\n\n| Ticket | Price |\n| --- | --- |\n| One | 1,250 [1] |\n| Two | 2,480 [1] |\n\nOthers say more [2]." }));
  await send(page, "Tell me more");
  const second = reply(page).last(), marks = second.locator(".page-number"), one = "Web page 1, Timetable of the harbour ferry";
  await expect(marks).toHaveCount(8);
  const notRead = "Web page 2, Other times, This page was only found, not read";
  const names = [one, `${one}, Not on this page: 1,240`, `${one}, Not on this page: 88`, notRead, one, one, `${one}, Not on this page: 2,480`, notRead];
  for (const [index, name] of names.entries()) await expect(marks.nth(index)).toHaveAccessibleName(name);
  const box = page.getByRole("dialog", { name: /^Web page 1,/ });
  await marks.nth(0).click();
  await expect(box.getByRole("link", { name: "Open the page" })).toBeVisible();
  await expect(box).not.toContainText("Not on this page");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await marks.nth(1).click();
  await expect(box).toContainText("Not on this page: 1,240");
  await expect(box).not.toContainText("88");
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(box).toBeVisible();
    await page.screenshot({ path: `test-results/web-sources-pictures/marks-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  // The same after the page was loaded again.
  await page.reload();
  for (const [index, name] of names.entries()) await expect(marks.nth(index)).toHaveAccessibleName(name);
});

test("a link the person did not write asks first, one they wrote and a source open at once", async ({ admin: page, server, script, web }) => {
  const { chat } = await online(page, server, web);
  await chat(false);
  script(() => ({ text: `An [early link](${evil}), as the paper says [4].` }));
  await send(page, "Is https://typed.example/a a good site?");
  // Without text from the web everything is as it always was, also a number that names no page.
  await expect(reply(page)).toContainText("as the paper says [4].");
  await expect(reply(page).locator(".page-number")).toHaveCount(0);
  await expect(reply(page).getByRole("link", { name: "early link" })).toHaveAttribute("href", evil);

  await chat();
  script(readsThen(`See [**this** one](${evil} "a harmless title"), [yours](https://typed.example/a), [the page](http://ferry.example/times), [the page and more](http://ferry.example/times#private) and [a letter](mailto:x@evil.example?body=private). It sails every hour [1].`));
  await send(page, "Look at http://ferry.example/times and typed.example/a");
  await expect(reply(page).getByRole("link", { name: "yours" })).toHaveAttribute("href", "https://typed.example/a");
  await expect(reply(page).getByRole("link", { name: "the page", exact: true })).toHaveAttribute("rel", "noopener noreferrer");
  await asksFirst(page, reply(page).getByRole("button", { name: "the page and more" }), "http://ferry.example/times#private");
  await asksFirst(page, reply(page).getByRole("button", { name: "a letter" }), "mailto:x@evil.example?body=private");
  const link = reply(page).getByRole("button", { name: "this one" });
  await asksFirst(page, link);
  await link.focus();
  await page.keyboard.press("Enter");
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(dialog(page)).toBeVisible();
    await page.screenshot({ path: `test-results/web-sources-pictures/link-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  const tab = page.context().waitForEvent("page");
  await dialog(page).getByRole("button", { name: "Open", exact: true }).click();
  const opened = await tab;
  await opened.waitForLoadState();
  expect([opened.url(), await opened.evaluate("document.referrer"), await opened.evaluate("window.opener")]).toEqual([evil, "", null]);
  await opened.close();
  await expect(dialog(page)).toBeHidden();
  await page.screenshot({ path: "test-results/web-sources-pictures/reply-390.png", animations: "disabled" });

  // Writing the address makes it the person's own, also in what was said before.
  script(() => ({ text: "All right." }));
  await send(page, `I know ${evil}`);
  await expect(reply(page).getByRole("link", { name: "this one" })).toHaveAttribute("href", evil);
});

test("text that was drawn before the web was read is drawn again, and an address from a shared chat is not the person's", async ({ admin: page, server, script, web }) => {
  const { chat, services, space } = await online(page, server, web);
  const id = await chat();
  script(() => ({ text: `An [early link](${evil}).` }));
  await send(page, `Somebody else wrote ${evil}`);
  await expect(reply(page).getByRole("link", { name: "early link" })).toHaveAttribute("href", evil);
  services.engine.append(space, id, "notice", { label: "shared-from", text: "The messages above come from somebody else." });
  script(readsThen(`A [late link](${evil}).`));
  await send(page, "Look at http://ferry.example/times");
  await asksFirst(page, reply(page).getByRole("button", { name: "late link" }));
  await asksFirst(page, reply(page).getByRole("button", { name: "early link" }));
});

test("a link in the summary of a compaction asks first, and so it does in agent work that continues the chat", async ({ admin: page, server, script, web }) => {
  const { chat, ada, show } = await online(page, server, web);
  const id = await chat();
  script(readsThen("It sails every hour [1]."));
  await send(page, "Look at http://ferry.example/times");
  await expect(reply(page).getByText("It sails every hour")).toBeVisible();
  script(() => ({ text: `They read of a [ferry](${evil}).` }));
  await ada.settled(id);
  await ada.call("conversations.compact", { id });
  await page.getByText("Read the summary").click();
  await asksFirst(page, page.getByRole("button", { name: "ferry", exact: true }));

  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  const agent = await ada.call("conversations.continueAsAgent", { id, workspaceId });
  await show(agent.id);
  script(() => ({ text: `As a [next step](${evil}).` }));
  await send(page, "Go on");
  await asksFirst(page, reply(page).getByRole("button", { name: "next step" }));
});

test("a link in a helper's report and in the summary of a job asks first", async ({ admin: page, server, script, web }) => {
  const { ada, show } = await online(page, server, web);
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  const { id } = await ada.call("conversations.create", { kind: "agent", web: true, workspaceId });
  await show(id);
  const isHelper = (request: FakeRequest) => JSON.stringify(request.messages.find(({ role }) => role === "user")?.content).includes("Find the timetable");
  const reads = readsThen(`I found [the report](${evil}).`);
  script((request, index) => (isHelper(request) ? reads(request, index) : last(request)?.role === "tool" ? { text: "The helper is done." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "find", helper: "scout", task: "Find the timetable." }] } }] }));
  await send(page, "Have a helper look at http://ferry.example/times");
  await expect(async () => {
    const allow = page.getByRole("region", { name: "Waiting for you" }).getByRole("button", { name: /^allow/i });
    if (await allow.count()) await allow.first().click({ timeout: 500 });
    await expect(reply(page).last()).toContainText("The helper is done.", { timeout: 500 });
  }).toPass();
  await page.locator(".helpers-card > summary").click();
  const report = page.getByRole("button", { name: "the report" });
  if (!(await report.isVisible())) await page.locator(".helper-toggle").first().click();
  await asksFirst(page, report.first());

  script(readsThen(`The job found [its link](${evil}).`));
  const job = await ada.call("jobs.create", { prompt: `Look at http://ferry.example/times, not at ${evil}`, workspaceId, mode: "ask", web: true });
  await show(job.conversationId);
  await expect(page.getByRole("region", { name: "Job" })).toContainText(/finished/i);
  await page.getByRole("region", { name: "Job" }).locator("summary").click();
  await asksFirst(page, page.getByRole("region", { name: "Job" }).getByRole("button", { name: "its link" }));
});

test("an address in a job's task asks first in the job, in its fork and in a fork of that, until the person writes it", async ({ admin: page, server, script, web }) => {
  const { ada, show } = await online(page, server, web);
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  script(readsThen(`The job found [its link](${evil}).`));
  const job = await ada.call("jobs.create", { prompt: `Look at http://ferry.example/times, not at ${evil}`, workspaceId, mode: "ask", web: true });
  await expect.poll(async () => (await ada.call("jobs.list", {})).find(({ id }) => id === job.id)?.state).toBe("finished");
  const { id: fork } = await ada.call("conversations.fork", { id: job.conversationId });
  const { id: again } = await ada.call("conversations.fork", { id: fork });
  for (const id of [job.conversationId, fork, again]) {
    await show(id);
    await asksFirst(page, reply(page).getByRole("button", { name: "its link" }));
  }
  script(() => ({ text: `[Yours](https://typed.example/a) and [that one](${evil}).` }));
  await send(page, "Now look at https://typed.example/a");
  await expect(reply(page).last().getByRole("link", { name: "Yours" })).toHaveAttribute("href", "https://typed.example/a");
  await asksFirst(page, reply(page).last().getByRole("button", { name: "that one" }));
  await send(page, `I know ${evil}`);
  await expect(reply(page).last().getByRole("link", { name: "that one" })).toHaveAttribute("href", evil);
});

test("what is open at a number stays open when the next reply names another page", async ({ admin: page, server, script, web }) => {
  const { ada, chat } = await online(page, server, web);
  const id = await chat();
  script(readsThen(`It sails every hour [1], says [this one](${evil}).`));
  await send(page, "Look at http://ferry.example/times");
  await reply(page).getByRole("button", { name: /^Web page 1,/ }).click();
  await page.getByRole("button", { name: "Show the saved text" }).click();
  const saved = page.getByRole("dialog", { name: "Web page 1", exact: true });
  await expect(saved).toContainText("1,250 crowns");
  web.site("other.example", () => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>Another</title></head><body><article><p>${"Another ferry sails at night. ".repeat(20)}</p></article></body></html>` }));
  script(readsThen("Another sails at night [2].", "http://other.example/"));
  await ada.settled(id);
  await ada.say(id, "And http://other.example/ ?");
  await expect(page.locator(".web-sources").last()).toContainText("Another");
  await expect(saved).toBeVisible();
  await page.keyboard.press("Escape");
  await asksFirst(page, reply(page).getByRole("button", { name: "this one" }));
});
