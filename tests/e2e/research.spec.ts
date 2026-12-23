import { mkdirSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { featureModules } from "../../packages/core/src/features.ts";
import { webOf } from "../../packages/core/src/online/web.ts";
import { researchOf } from "../../packages/core/src/research/research.ts";
import type { Run, Steps } from "../../packages/core/src/research/run.ts";
import type { Services } from "../../packages/core/src/server/services.ts";
import { SERVER_OWNER } from "../../packages/core/src/storage/secrets.ts";
import type { ResearchPlan } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel, type FakeReply } from "../fixtures/fake-model.ts";
import { FakeWeb } from "../fixtures/fake-web.ts";
import { addSites, askOf, goodModel, opened, question as aboutHerons, searchFor } from "../fixtures/research.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test as base } from "./helpers.ts";

const question = "Is a heat pump worth it in an old house?";
const plan: ResearchPlan = {
  title: "Heat pumps in old houses", questions: [{ text: "Which country is the house in?", answer: "" }],
  parts: [{ text: "How much heat an old house needs on a cold day", queries: ["heat loss old house", "radiator temperature heat pump"] }, { text: "What it costs to run", queries: ["heat pump running costs"] }, { text: "Noise", queries: ["heat pump noise neighbours"] }],
};

/** Made-up steps that go on only when the test lets them. */
class Work {
  readonly #doors = new Map<string, { open: () => void; passed: Promise<void> }>();
  readonly begun: string[] = [];
  /** The plan that the work was given. */
  plan: ResearchPlan | null = null;
  problem = "";
  services!: Services;
  #door(name: string) {
    let door = this.#doors.get(name);
    if (!door) { const { promise, resolve } = Promise.withResolvers<void>(); door = { open: resolve, passed: promise }; this.#doors.set(name, door); }
    return door;
  }
  /** Lets this step come to its end. */
  let(...names: string[]): void { for (const name of names) this.#door(name).open(); }
  async #wait(name: string): Promise<void> { this.begun.push(name); await this.#door(name).passed; }
  readonly steps: Steps = {
    plan: (run) => run.piece("plan", "1", async () => { await this.#wait("plan"); return plan; }),
    work: async (run: Run) => {
      this.plan = run.plan;
      const { pages } = webOf(this.services);
      run.count({ searches: 0 });
      await run.piece("search", "1", () => this.#wait("search"));
      const found = pages.list(run.space, run.conversationId);
      if (found.length === 0) pages.found(run.space, run.conversationId, ["Heat loss of houses", "Prices of heat"].map((title, index) => ({ address: `https://site${index + 1}.example/page`, title, snippet: "", date: null })), true, "research");
      run.count({ searches: 7, pages: 2, facts: 34 });
      if (run.mayRead) await run.piece("read", "1", async () => { await this.#wait("read"); if (this.problem) throw new Error(this.problem); });
      await run.piece("write", "1", async () => { run.count({ sections: 4, sectionsDone: 1 }); await this.#wait("write"); });
      return { title: "Heat pumps in old houses", summary: "Often, yes.", report: "# Heat pumps in old houses\n\nOften, yes.\n" };
    },
  };
}
const test = base.extend<{ work: Work }>({
  // oxlint-disable-next-line no-empty-pattern
  work: async ({}, use) => { await use(new Work()); },
  server: async ({ work }, use) => {
    const made = { name: "made", create: (services: Services) => { work.services = services; researchOf(services).steps = work.steps; return {}; } };
    const server = await startTestServer({ model: new FakeModel(() => ({ text: "Hello from the model." })), features: [...featureModules, made] });
    await use(server);
    await server.stop();
  },
});

async function searching(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  await ada.confirmed("web.saveSettings", { provider: "wikipedia" });
  return ada;
}
const button = (page: Page) => page.getByRole("button", { name: "Research", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Research", exact: true });
const card = (page: Page) => page.getByRole("region", { name: /^Research: / });
const act = (page: Page, name: string) => card(page).getByRole("button", { name, exact: true });
const begin = async (page: Page, withoutPlan = false) => {
  await box(page).fill(question);
  await button(page).click();
  if (withoutPlan) await dialog(page).getByRole("checkbox", { name: "Start without showing me the plan" }).check();
  await dialog(page).getByRole("button", { name: "Start" }).click();
  await expect(card(page)).toBeVisible();
};
/** What sticks out of its box. */
const cutOff = (part: Locator) => part.evaluate((element) => {
  const { left, right } = element.getBoundingClientRect();
  return [element, ...element.querySelectorAll("*")].filter((each) => { const { width, left: from, right: to } = each.getBoundingClientRect(); return width > 0 && (from < left - 1 || to > right + 1); }).map((each) => each.outerHTML.slice(0, 120));
});
async function pictures(page: Page, name: string, part: Locator): Promise<void> {
  mkdirSync("test-results/research-pictures", { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(300);
      expect(await cutOff(part), `${name} at ${width} pixels`).toEqual([]);
      await page.screenshot({ path: `test-results/research-pictures/${name}-${width}-${colorScheme}.png` });
    }
  }
}

test("a question becomes a plan that can be changed, then work whose progress shows, and a report in the side panel", async ({ admin: page, server, work }) => {
  await expect(button(page)).toHaveCount(0);
  await searching(server);
  await box(page).fill(question);
  await button(page).click();
  await expect(dialog(page)).toContainText("Search words made from your question go to Wikipedia. The report takes up to 30 minutes, longer when others use the model.");
  await expect(dialog(page).getByRole("textbox", { name: "Question" })).toHaveValue(question);
  await expect(dialog(page).getByRole("radio", { name: /^Standard/ })).toBeChecked();
  await expect(dialog(page).getByRole("checkbox", { name: "Use the project's files" })).toHaveCount(0);
  await pictures(page, "dialog", dialog(page));
  await dialog(page).getByRole("radio", { name: /^Thorough/ }).check();
  await expect(dialog(page)).toContainText("up to 90 minutes");
  await dialog(page).getByRole("button", { name: "Start" }).click();

  await expect(card(page)).toContainText("Making the plan");
  await expect(box(page)).toHaveValue("");
  await expect(page.getByText("You started research on the web")).toBeVisible();
  // The person writes on. The plan that comes does not take the focus away.
  await box(page).fill("meanwhile");
  work.let("plan");
  await expect(card(page)).toContainText("The plan is ready.");
  await expect(box(page)).toBeFocused();
  await box(page).fill("");
  await page.setViewportSize({ width: 390, height: 844 });
  await card(page).getByRole("textbox", { name: "Which country is the house in?" }).fill("Norway");
  await card(page).getByRole("textbox", { name: "Part 2" }).fill("What it costs to buy");
  await card(page).getByRole("button", { name: "Remove part 3" }).click();
  const queries = card(page).getByRole("group", { name: "Part 2" }).getByRole("textbox", { name: "Search words" });
  await queries.fill("");
  await act(page, "Start").click();
  await expect(card(page)).toContainText("Write one to three searches, each on its own line.");
  await queries.fill("heat pump price\nheat pump grant norway");
  await expect(card(page)).not.toContainText("Write one to three searches");
  // Start stays in sight, however long the plan is.
  await expect(act(page, "Start")).toBeInViewport({ ratio: 1 });
  await pictures(page, "plan", card(page));
  await act(page, "Start").click();
  await expect(card(page)).toContainText("Searching the web");
  expect(work.plan).toEqual({ ...plan, questions: [{ text: "Which country is the house in?", answer: "Norway" }], parts: [plan.parts[0], { text: "What it costs to buy", queries: ["heat pump price", "heat pump grant norway"] }] });

  work.let("search");
  await expect(card(page)).toContainText("Reading pages");
  await expect(card(page)).toContainText("2 of 50 pages, 34 facts, 7 of 30 searches");
  await card(page).getByText("Pages", { exact: true }).click();
  await expect(card(page).getByRole("listitem")).toHaveCount(2);
  await expect(card(page)).toContainText("site1.example");
  await pictures(page, "reading", card(page));
  // Each step is read out once, whatever happens to the numbers.
  await expect(page.locator("[aria-live]").getByText("Reading pages")).toHaveCount(1);
  // A chat goes on beside it.
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  work.let("read");
  await expect(card(page)).toContainText("1 of 4 sections");
  await expect(act(page, "Finish now")).toHaveCount(0);
  work.let("write");
  await expect(card(page)).toContainText("The report is ready");
  // At this width there is room beside the chat, so it opens by itself.
  const report = page.frameLocator(".panel iframe").getByRole("heading", { name: "Heat pumps in old houses" });
  await expect(report).toBeVisible();
  await pictures(page, "finished", card(page));
  await page.getByRole("complementary").getByRole("button", { name: "Close" }).first().click();
  await act(page, "Open the report").click();
  await expect(report).toBeVisible();
  await page.getByRole("complementary").getByRole("button", { name: "Close" }).first().click();
  await act(page, "Hide this").click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText("The research report is ready")).toBeVisible();
});

test("loading the page again in the middle shows the same card, and so does another window", async ({ admin: page, server, work }) => {
  await searching(server);
  work.let("plan", "search");
  await begin(page, true);
  await expect(card(page)).toContainText("Reading pages");
  const said = await card(page).innerText();
  await page.reload();
  await expect(card(page)).toContainText("Reading pages");
  expect(await card(page).innerText()).toBe(said);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(card(other)).toContainText("Reading pages");
  await act(other, "Pause").click();
  await expect(card(page)).toContainText("Paused");
  await act(page, "Continue").click();
  await expect(card(other)).toContainText("Reading pages");
  // The next time the tick stands as it was left.
  await button(page).click();
  await expect(dialog(page).getByRole("checkbox", { name: "Start without showing me the plan" })).toBeChecked();
});

test("a new chat begins as it was set up, and an attached file waits there for the next message", async ({ admin: page, server, work }) => {
  const ada = await searching(server), { connections } = server.core.services;
  connections.updateModel("ada", { connectionId: connections.list(SERVER_OWNER)[0]?.id as string, model: "fake-model" }, { reasoning: true });
  await page.reload();
  await page.locator("summary", { hasText: "Instructions for this chat" }).click();
  await page.getByRole("textbox", { name: "Instructions for this chat" }).fill("Write in Norwegian.");
  await page.locator(".composer .picker-effort").click();
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
  await page.getByRole("button", { name: "Use the web", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Switch on" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files", exact: true }).click();
  await (await chooser).setFiles({ name: "house.txt", mimeType: "text/plain", buffer: Buffer.from("The house was built in 1911.") });
  const files = page.getByRole("list", { name: "Attached files" });
  await expect(files).toContainText("house.txt");
  await box(page).fill(question);
  await button(page).click();
  await expect(dialog(page)).toContainText("Research does not read the attached files.");
  await pictures(page, "dialog-files", dialog(page));
  work.let("plan");
  await dialog(page).getByRole("button", { name: "Start" }).click();
  await expect(card(page)).toContainText("The plan is ready.");
  await expect(page.getByRole("heading", { name: question })).toBeVisible();
  await expect(files).toContainText("house.txt");
  await pictures(page, "files-wait", files);
  const [{ conversationId } = { conversationId: "" }] = await ada.call("research.list", {});
  expect((await ada.call("conversations.open", { id: conversationId })).conversation).toMatchObject({ effort: "high", instructions: "Write in Norwegian.", web: "on" });
  await send(page, "What does the file say?");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("The house was built in 1911.");
  expect(await ada.call("conversations.list", {})).toHaveLength(1);
});

test("research that is refused leaves no empty chat behind", async ({ admin: page, server }) => {
  const ada = await searching(server);
  await box(page).fill(question);
  await button(page).click();
  // One of several reasons to refuse it.
  researchOf(server.core.services).steps = undefined;
  await dialog(page).getByRole("button", { name: "Start" }).click();
  await expect(page.getByText("This version cannot do research yet.")).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: "Question" })).toHaveValue(question);
  await expect.poll(async () => (await ada.call("conversations.list", {})).length).toBe(0);
});

test("Finish now leads to a report", async ({ admin: page, server, work }) => {
  await searching(server);
  work.let("plan");
  await begin(page, true);
  await expect(card(page)).toContainText("Searching the web");
  await act(page, "Finish now").click();
  await expect(card(page)).toContainText("The report is being written from what there is.");
  work.let("search", "write");
  await expect(card(page)).toContainText("The report is ready");
  expect(work.begun).not.toContain("read");
});

test("a second one waits for its turn, and cancelling asks first once something was found", async ({ admin: page, server, work }) => {
  const ada = await searching(server);
  work.let("plan", "search");
  await begin(page, true);
  await expect(card(page)).toContainText("Reading pages");
  const [first] = await ada.call("research.list", {});
  await ada.call("research.start", { conversationId: first!.conversationId, question: "And in a new house?", size: "short", askFirst: false });
  await expect(card(page)).toHaveCount(2);
  await expect(card(page).nth(1)).toContainText("Waiting for its turn, place 1");
  await pictures(page, "two", card(page).nth(1));
  await card(page).nth(1).getByRole("button", { name: "Cancel" }).click();
  await expect(card(page)).toHaveCount(1);
  await act(page, "Cancel").click();
  const sure = page.getByRole("dialog", { name: "Cancel this research?" });
  await sure.getByRole("button", { name: "Cancel the research" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText("You cancelled the research")).toHaveCount(2);
});

test("one that failed says why and can be tried again", async ({ admin: page, server, work }) => {
  await searching(server);
  work.problem = "broken";
  work.let("plan", "search", "read", "write");
  await begin(page, true);
  await expect(card(page)).toContainText("There is no report");
  await expect(card(page)).toContainText("Something went wrong inside the server.");
  await pictures(page, "failed", card(page));
  work.problem = "";
  await act(page, "Try again").click();
  await expect(card(page)).toContainText("The report is ready");
});

test("it is offered only where it can run", async ({ admin: page, server }) => {
  const ada = await searching(server);
  await expect(button(page)).toBeVisible();
  const incognito = page.getByRole("switch", { name: "Incognito" });
  await incognito.click();
  await expect(button(page)).toHaveCount(0);
  await incognito.click();
  await expect(button(page)).toBeVisible();
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(page.getByRole("button", { name: "Use the web", exact: true })).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await page.goto(`http://localhost:${server.port}/#/`);
  await expect(button(page)).toBeVisible();
  await ada.confirmed("web.saveSettings", { provider: "none", pages: true });
  await expect(button(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use the web", exact: true })).toBeVisible();
});

test("in a project its files can be used, and a model without tools can still do research", async ({ admin: page, server }) => {
  const ada = await searching(server);
  const project = await ada.call("projects.create", { name: "House" });
  const { conversationId } = await ada.call("research.start", { conversationId: null, projectId: project.id, question, size: "short" });
  const { connections } = server.core.services;
  connections.updateModel("ada", { connectionId: connections.list(SERVER_OWNER)[0]?.id as string, model: "fake-model" }, { tools: false });
  await page.goto(`http://localhost:${server.port}/#/c/${conversationId}`);
  await page.reload();
  await expect(page.getByRole("button", { name: "Use the web", exact: true })).toHaveAttribute("aria-description", "This model cannot look things up by itself. Research still works.");
  await button(page).click();
  const files = dialog(page).getByRole("checkbox", { name: /^Use the project's files/ });
  await files.check();
  await expect(dialog(page)).toContainText("They are used only after the last search.");
  await dialog(page).getByRole("textbox", { name: "Question" }).fill("What about noise?");
  await dialog(page).getByRole("button", { name: "Start" }).click();
  await expect(card(page)).toHaveCount(2);
  expect((await ada.call("research.list", {})).filter((each) => each.useProject).map((each) => each.question)).toEqual(["What about noise?"]);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("research stands in the menu of the paperclip", async ({ admin: page, server }) => {
    await searching(server);
    await box(page).fill(question);
    await page.getByRole("button", { name: "Attach files or start research" }).tap();
    await page.getByRole("menuitem", { name: "Research" }).tap();
    await expect(dialog(page).getByRole("textbox", { name: "Question" })).toHaveValue(question);
    await page.waitForTimeout(300);
    await page.screenshot({ path: "test-results/research-pictures/phone-dialog.png" });
  });
});

/** The server as people run it: nothing of research is made up, only the sites, the search service and what the model says. */
const whole = base.extend<{ web: FakeWeb }>({
  // oxlint-disable-next-line no-empty-pattern
  web: async ({}, use) => { const web = new FakeWeb(); addSites(web); await use(web); },
  server: async ({ web }, use) => { const server = await startTestServer({ web, model: new FakeModel(() => ({ text: "Hello from the model." })) }); await use(server); await server.stop(); },
});
whole.describe("a whole research", () => {
  // The page is loaded from a second server after the restart, which has another port.
  whole.use({ hostile: true });
  whole("goes from the question to the report on the screen, with a restart of the server in the middle", async ({ admin: page, server, web }) => {
    const says = goodModel(), sent: string[] = [], { write } = says;
    let held = 0;
    says.write = (request): FakeReply => (++held === 2 ? { text: "x".repeat(6000), delayMs: 1000 } : write(request));
    const use = (one: TestServer) => {
      webOf(one.core.services).adapters = [searchFor(sent)];
      one.model.script = (request) => { const ask = askOf(request); return ask ? says[ask](request) : { text: "Hello from the model." }; };
    };
    use(server);
    await searching(server);
    await box(page).fill(aboutHerons);
    await button(page).click();
    await dialog(page).getByRole("button", { name: "Start" }).click();
    await expect(card(page)).toContainText("The plan is ready.");
    await expect(card(page).getByRole("textbox", { name: "Part 1" })).toHaveValue("Where they nest");
    await act(page, "Start").click();
    await expect(card(page)).toContainText("1 of 3 sections", { timeout: 30_000 });
    await expect(card(page)).toContainText("6 of 20 pages, 6 facts, 3 of 12 searches");
    await expect.poll(() => held).toBe(2);
    await pictures(page, "whole-writing", card(page));

    const { dir, model, modelPort } = server, { hash } = new URL(page.url());
    await server.stop();
    const again = await startTestServer({ dir, model, modelPort, web });
    try {
      use(again);
      await page.goto(`http://localhost:${again.port}/${hash}`);
      await expect(card(page)).toContainText("The report is ready", { timeout: 30_000 });
      expect([sent.length, opened(web).length]).toEqual([3, 6]);
      await act(page, "Open the report").click();
      const report = page.frameLocator(".panel iframe");
      for (const name of ["The life of herons", "Nests", "Food", "Size", "Sources"]) await expect(report.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(report.getByText("A colony can hold 240 nests [2] (one source).")).toBeVisible();
      await expect(report.getByRole("link", { name: "[2]" }).first()).toHaveAttribute("href", "http://trees.example/");
      await expect(report.locator("body")).toContainText("Written by fake-model on");
      await expect(report.locator("body")).toContainText("from 6 pages.");
      await expect(page.getByText("The research report is ready")).toBeVisible();
      await pictures(page, "whole-report", page.locator(".panel iframe"));
    } finally { await again.stop(); }
  });
});
