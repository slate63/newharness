import type { FakeReply, FakeRequest } from "../fixtures/fake-model.ts";
import type { Page } from "@playwright/test";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

const tasks = [
  { id: "find-pages", helper: "scout", task: "Find every page that shows the opening hours, and say how each one writes them." },
  { id: "header", helper: "builder", task: "Put the opening hours in the header.", needs: ["find-pages"], files: ["site/header.html"], check: "The header shows the hours." },
  { id: "footer", helper: "builder", task: "Put the opening hours in the footer.", needs: ["find-pages"], files: ["site/footer.html"] },
  { id: "review", helper: "reviewer", task: "Check that the header and the footer say the same.", needs: ["header", "footer"] },
];
const reports: Record<string, string> = {
  "find-pages": "Two places show the hours:\n\n- `site/header.html`, as **9 to 5**\n- `site/footer.html`, as **09:00-17:00**\n\n" + "More about it. ".repeat(1500),
  header: "I wrote `site/header.html`. It says 9 to 5.", footer: "I wrote `site/footer.html`. It says 9 to 5.",
};
/** Known by the text of the first message; the reviewer's model breaks. */
const siteScript = (request: FakeRequest): FakeReply => {
  const opening = JSON.stringify(request.messages.find((message) => message.role === "user")?.content);
  const turn = request.messages.filter((message) => message.role === "assistant").length;
  const task = tasks.find((entry) => opening.includes(entry.task));
  if (!task) return turn === 0 ? { text: "I will split this up.", calls: [{ name: "delegate", args: { tasks } }] } : { text: "The hours are in both places. The review did not work, so look at it once more." };
  if (task.id === "review") return { error: { status: 400, message: "the model stopped working" } };
  if (task.files && turn === 0) return { calls: [{ name: "write", args: { path: task.files[0], content: "<p>Open 9 to 5</p>\n" } }] };
  return { text: reports[task.id] as string };
};

test("several helpers: each is shown as it works, says when it asks, and reports", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script(siteScript);
  await send(page, "Show the opening hours everywhere");
  const cards = page.getByRole("region", { name: "Waiting for you" });
  await expect(cards.getByText("For the helper header (Builder)")).toBeVisible();
  await expect(cards.getByText("For the helper footer (Builder)")).toBeVisible();
  const helpers = page.getByRole("article").getByRole("list").filter({ hasText: "find-pages" }).first();
  const item = (id: string) => helpers.getByRole("listitem").filter({ has: page.getByRole("button", { name: id, exact: true }) });
  await expect(item("header")).toContainText("Waiting for you");
  // Someone who opens the conversation only now sees the same.
  await page.reload();
  await expect(helpers.getByText("Not started yet")).toBeVisible();
  await expect(helpers.getByText("Done", { exact: true })).toBeVisible();
  // What a helper was asked can be read before anything is allowed.
  const header = item("header");
  await header.getByRole("button", { name: "header", exact: true }).click();
  await expect(header.getByText("May change site/header.html")).toBeVisible();
  await expect(header.getByText("What it was asked")).toBeVisible();
  await expect(header.getByText("Put the opening hours in the header.").last()).toBeVisible();
  await expect(header.getByText("Done when: The header shows the hours.")).toBeVisible();
  await header.getByRole("button", { name: "header", exact: true }).click();
  await expect(page.getByText("Hand off work")).toBeVisible();

  // By name alone, as a screen reader has it, each request can be told from the other.
  await expect(cards.getByRole("group", { name: "For the helper header (Builder)" })).toHaveCount(1);
  await cards.getByRole("button", { name: /^allow.*For the helper footer \(Builder\)$/i }).first().click();
  await expect(cards.getByText("For the helper footer (Builder)")).toHaveCount(0);
  await cards.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("The review did not work")).toBeVisible();
  await page.getByText("3 of 4 done, 1 not done", { exact: true }).click();
  await expect(helpers.getByText("It says 9 to 5.").first()).toBeVisible();
  await expect(helpers.getByText("the model stopped working")).toBeVisible();
  await item("find-pages").getByRole("button", { name: "find-pages", exact: true }).click();
  await expect(helpers.getByText("too long to show in full")).toHaveCount(1);
  await expect(item("find-pages").getByText("May change")).toHaveCount(0);
});

/** Six tasks, two at a time. The builders write for as long as the test looks. */
const plan = [
  { id: "find-pages", helper: "scout", task: "Find every page that shows the opening hours. Say how each one writes them." },
  { id: "header", helper: "builder", task: "Put the opening hours in the header. Keep its colours as they are.", needs: ["find-pages"], files: ["site/header.html"], check: "The header shows the hours." },
  { id: "footer", helper: "builder", task: "Put the opening hours in the footer.", needs: ["find-pages"], files: ["site/footer.html", "site/styles/footer.css"] },
  { id: "contact", helper: "builder", task: "Write the page with the address, the telephone number and the way to get there.", needs: ["find-pages"], files: ["site/contact.html"] },
  { id: "join", helper: "joiner", task: "Make the pieces work together.", needs: ["header", "footer"] },
  { id: "review", helper: "reviewer", task: "Check that every page says the same.", needs: ["join", "contact"] },
];
const pace = { delayMs: 20 };
const long = (id: string): string => `Working on **${id}** now. `.repeat(1000);
async function begin(page: Page, server: TestServer, script: (script: (request: FakeRequest) => FakeReply) => void): Promise<void> {
  server.core.services.engine.helpersAtOnce = () => 2;
  script((request) => {
    const opening = JSON.stringify(request.messages.find((message) => message.role === "user")?.content);
    const turn = request.messages.filter((message) => message.role === "assistant").length;
    const task = plan.find((entry) => opening.includes(entry.task));
    if (!task) return turn === 0 ? { text: "I will split this up.", calls: [{ name: "delegate", args: { tasks: plan } }] } : { text: "That is as far as it went." };
    if (task.files && turn === 0) return { calls: [{ name: "write", args: { path: task.files[0], content: "<p>Open 9 to 5</p>\n" } }] };
    if (task.files) return { text: long(task.id), ...pace };
    return { text: `Two places show the hours, for ${task.id}.` };
  });
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  await page.getByRole("radio", { name: /accept edits/i }).check();
  await send(page, "Show the opening hours everywhere");
  await expect(page.getByText(/1 of 6 done, 2 at work/)).toBeVisible();
}
const list = (page: Page) => page.getByRole("list", { name: "Tasks" });
const taskIn = (page: Page, id: string) => list(page).getByRole("listitem").filter({ has: page.getByRole("button", { name: id, exact: true }) });
const toggleOf = (page: Page, id: string) => list(page).getByRole("button", { name: id, exact: true });
const wide = (page: Page) => page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth);

test("the work of helpers can be watched, on two devices, and one of them stopped, with the keyboard alone", async ({ admin: page, server, script, browser }) => {
  await begin(page, server, script);
  await expect(taskIn(page, "find-pages")).toContainText("Done");
  await expect(taskIn(page, "find-pages")).toContainText("Two places show the hours, for find-pages.");
  await expect(taskIn(page, "header")).toContainText("At the same time as footer");
  await expect(taskIn(page, "contact")).toContainText("Waits for its turn");
  await expect(taskIn(page, "join")).toContainText("Waits for header and footer");
  // One has the model and the other waits for it; both say so.
  await expect(list(page).getByText("Writing", { exact: true })).toHaveCount(1);
  await expect(list(page).getByText("Waiting for the model to be free")).toHaveCount(1);
  const time = taskIn(page, "header").locator(".helper-time");
  const before = await time.textContent();
  await expect(time).not.toHaveText(before ?? "");

  // By keyboard: open the task that writes.
  await toggleOf(page, "header").focus();
  await page.keyboard.press("Enter");
  await expect(toggleOf(page, "header")).toHaveAttribute("aria-expanded", "true");
  const header = taskIn(page, "header");
  await expect(header.getByText("Done when: The header shows the hours.")).toBeVisible();
  await expect(header.getByText("May change site/header.html")).toBeVisible();
  await expect(header.getByRole("listitem").filter({ hasText: "Write file" })).toContainText("created /workspace/site/header.html");
  const text = header.getByRole("region", { name: "Latest text: header" });
  await expect(text.getByText("header").first()).toBeVisible();
  const length = (await text.textContent())?.length ?? 0;
  await expect.poll(async () => (await text.textContent())?.length ?? 0).toBeGreaterThan(length);
  await expect(header.getByRole("textbox")).toHaveCount(0);

  // Another device, and this one after a reload, are right at once.
  const other = await (await browser.newContext()).newPage();
  await other.goto(page.url());
  await other.getByLabel(/^username/i).fill("ada");
  await other.locator("input[type=password]").first().fill(password);
  await other.keyboard.press("Enter");
  await page.reload();
  for (const each of [page, other]) {
    await expect(each.getByText(/1 of 6 done, 2 at work/)).toBeVisible();
    await expect(taskIn(each, "join")).toContainText("Waits for header and footer");
    await toggleOf(each, "header").click();
    await expect(taskIn(each, "header").getByRole("region", { name: "Latest text: header" })).toBeVisible();
  }

  // Stopping one leaves the others alone, and the focus stays where it was.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Stop header" })).toBeFocused();
  await page.keyboard.press("Enter");
  for (const each of [page, other]) {
    await expect(taskIn(each, "header")).toContainText("Stopped");
    await expect(taskIn(each, "join")).toContainText("Skipped");
    await expect(taskIn(each, "join")).toContainText("it needs header, which was stopped");
    await expect(taskIn(each, "footer")).toContainText("Working");
    await expect(taskIn(each, "contact")).toContainText("Working");
  }
  await expect(toggleOf(page, "header")).toBeFocused();
  await expect(page.locator("[aria-live]").getByText(/1 of 6 done, 2 at work, 3 not done/)).toBeAttached();
  await expect(page.locator("[aria-live]").getByText(/Writing|site\/header/)).toHaveCount(0);

  // Everything is still stopped with the one button, and the card then says how it ended.
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  for (const each of [page, other]) await expect(each.getByText("1 of 6 done, 5 not done").first()).toBeVisible();
  await expect(header.getByText("It worked at the same time as")).toBeVisible();
  await expect(page.locator("[aria-live]").getByText(/The helpers are finished/)).toBeAttached();
  await page.reload();
  await page.getByText("1 of 6 done, 5 not done").click();
  await toggleOf(page, "header").click();
  await expect(header.getByText("created /workspace/site/header.html")).toBeVisible();
  await expect(list(page).getByRole("button", { name: /^Stop/ })).toHaveCount(0);
  await other.context().close();
});

test("on a phone the map fits, and a task can be opened and stopped", async ({ admin: page, server, script }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await begin(page, server, script);
  await toggleOf(page, "footer").click();
  await expect(taskIn(page, "footer").getByText("May change site/footer.html, site/styles/footer.css")).toBeVisible();
  await expect(taskIn(page, "footer").getByText("What it did")).toBeAttached();
  // What was opened stays in place, although everything around it grows.
  await new Promise((resolve) => { setTimeout(resolve, 1200); });
  await expect(toggleOf(page, "footer")).toBeInViewport();
  expect(await wide(page)).toBeLessThanOrEqual(0);
  expect(await list(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Stop footer" }).click();
  await expect(taskIn(page, "footer")).toContainText("Stopped");
  await expect(taskIn(page, "header")).toContainText("Working");
  const summary = page.locator("summary").filter({ hasText: "2 at work, 3 not done" });
  await expect(summary).toBeVisible();
  expect(await summary.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

test("work that a stop of the server cut short does not look as if it went on", async ({ admin: page, server }) => {
  const { services } = server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const model = services.connections.defaultModel(space.id);
  if (!model) throw new Error("There is no model.");
  const { id } = space.createConversation({ kind: "agent", pinned: false, incognito: false, projectId: null, workspaceId: null, model, window: "agent", effort: "off", mode: "ask", instructions: "", title: "Cut off" });
  space.conversations.append(id, "user", { text: "go", attachments: [] });
  space.conversations.append(id, "assistant", { text: "", reasoning: "", toolCalls: [{ id: "c1", name: "delegate", arguments: JSON.stringify({ tasks: plan }) }], model: "m", finish: "tools" });
  services.engine.closeOpenCalls(space, id, "The server stopped while helpers were at work, so this may have been done in part.");
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await page.getByText("Cut short").first().click();
  await expect(list(page).getByText("Cut short")).toHaveCount(6);
  await expect(page.getByText("may have been done in part")).toBeVisible();
  await expect(list(page).getByText(/Working|Not started yet/)).toHaveCount(0);
  await expect(list(page).getByRole("button", { name: /^Stop/ })).toHaveCount(0);
});
