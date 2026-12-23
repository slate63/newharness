import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import type { CommandStatus } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

const last = (request: FakeRequest) => request.messages.at(-1);
const reply = (page: Page) => page.getByRole("article", { name: "Assistant" });
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const table = "month,rain\nMay,<b>12</b>\n";
/** The letters of the narrowest test are as wide as they get on any system. */
const wideLetters = (page: Page) => page.addStyleTag({ content: ":root { --sans: Verdana, 'DejaVu Sans', sans-serif !important; --mono: Verdana, 'DejaVu Sans Mono', monospace !important; }" });
/** What is wider than its place. */
const tooWide = `(() => {
  const inner = [...document.querySelectorAll(".transcript, .panel-body, dialog[open], .panel-head, .item-bar, .made-card, .conversation > .screen-head")].filter((each) => each.scrollWidth > each.clientWidth);
  return [document.documentElement.scrollWidth > innerWidth ? "page" : "", ...inner.map((each) => each.className)].filter(Boolean);
})()`;
const fits = async (page: Page) => expect(await page.evaluate(tooWide)).toEqual([]);

/** Commands need a sandbox, which this computer may not have: this one only puts files into the chat's folder. */
async function setup(page: Page, server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core, space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const status: CommandStatus = { engine: "sandbox", reason: "", background: true, network: false, device: null };
  /** Null takes the file away. */
  const makes: { files: Record<string, string | Buffer | null> } = { files: {} };
  enginesOf(services).set("sandbox", { status: () => status, open: (place) => ({
    status: () => status, longestMs: 1000, background: () => [], close: async () => {}, runInBackground: async () => ({ handle: "bg1", outputPath: "/spill/bg1.txt" }),
    run: async () => {
      const folder = place.roots().find((root) => root.inside === "/workspace")?.host as string;
      for (const [name, content] of Object.entries(makes.files)) {
        if (content === null) { rmSync(join(folder, name)); continue; }
        mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), content);
      }
      return { exitCode: 0, output: "done\n", timedOut: false, stopped: false };
    },
  }) });
  const chat = async () => {
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    space.storeFor(id).update(id, { consents: ["run"] });
    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    await expect(box(page)).toBeVisible();
    return id;
  };
  /** One reply that runs a command, which makes these files, and then says this. */
  const making = async (files: typeof makes.files, text: string) => {
    makes.files = files;
    server.model.script = (request) => (last(request)?.role === "tool" ? { text } : { calls: [{ name: "run", args: { command: "python3 make_report.py" } }] });
    await send(page, "make it");
  };
  return { ada, services, space, chat, making, folderOf: (id: string) => join(space.conversationFolder(id), "scratch") };
}

test("files a chat made are shown under their step, opened, kept, attached, and said to be gone", async ({ admin: page, server }) => {
  const { ada, services, space, chat, making, folderOf } = await setup(page, server);
  const project = await ada.call("projects.create", { name: "Garden" });
  const id = await chat();
  await expect(page.getByRole("button", { name: /^Files \(/ })).toHaveCount(0);
  await making({ "report.csv": table, "chart.png": png }, "I made `report.csv` and [the chart](/workspace/chart.png). Not `other.csv`, nor [this](/api/session).");

  // Under the step that made them.
  const cards = reply(page).getByRole("list", { name: "Files" });
  await expect(cards.getByRole("listitem")).toHaveCount(2);
  await expect(cards).toContainText("chart.png");
  await expect(page.getByRole("button", { name: "Files (2)" })).toBeVisible();

  // The reply opens them by name. What is no file stays text.
  await expect(reply(page).getByRole("button", { name: "other.csv" })).toHaveCount(0);
  await expect(reply(page).getByText("this", { exact: true })).not.toHaveAttribute("href");
  await reply(page).getByRole("button", { name: "report.csv", exact: true }).click();
  await expect(panel(page).getByRole("heading", { name: "report.csv" })).toBeVisible();
  // As text and nothing else.
  await expect(panel(page).getByRole("region", { name: "report.csv" })).toHaveText(table);
  await reply(page).getByRole("button", { name: "the chart" }).click();
  await expect(panel(page).getByRole("heading", { name: "chart.png" })).toBeVisible();
  await expect(panel(page).getByText("This kind of file cannot be shown here. Download it.")).toBeVisible();

  // The list, with what a tool hands over.
  await services.spaces.made.keep(space, id, { name: "invoice.pdf", bytes: Buffer.from("%PDF-1.4 "), eventId: null, place: "tool" });
  await expect(page.getByRole("button", { name: "Files (3)" })).toBeVisible();
  await panel(page).getByRole("button", { name: "All files" }).click();
  await expect(panel(page).getByRole("listitem")).toHaveCount(3);
  await expect(panel(page)).toContainText("These files go when the chat is deleted.");
  for (const [button, name] of [["Download: invoice.pdf", "invoice.pdf"], ["Download all", /\.zip$/]] as const) {
    const download = page.waitForEvent("download");
    await panel(page).getByRole("button", { name: button }).click();
    expect((await download).suggestedFilename()).toMatch(name);
  }

  // Kept twice in a project: nothing is replaced, and the name it got is said.
  for (const name of ["report.csv", "report (2).csv"]) {
    await panel(page).getByRole("button", { name: "Keep: report.csv" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Keep", exact: true }).click();
    await expect(page.getByText(`Kept in Garden as ${name}.`)).toBeVisible();
  }
  expect(services.projects.get(space, project.id).files.map((file) => file.name).sort()).toEqual(["report (2).csv", "report.csv"]);

  await cards.getByRole("button", { name: "Attach to my message: report.csv" }).click();
  await expect(page.locator(".composer").getByRole("list", { name: "Attached files" })).toContainText("Read as text");
  await making({}, "I read it.");
  await expect(reply(page).last()).toContainText("I read it.");
  expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("month,rain");

  // A command that only takes a file away names none, and the open page says it all the same.
  await making({ "chart.png": null }, "I tidied up.");
  await expect(cards).toContainText("This file is no longer there.");
  await expect(cards.getByRole("button", { name: /chart\.png/ })).toHaveCount(0);

  rmSync(join(folderOf(id), "report.csv"));
  await page.reload();
  await expect(page.getByRole("button", { name: "Files (1)" })).toBeVisible();
  await expect(cards.getByText("This file is no longer there.")).toHaveCount(2);
  await expect(cards.getByRole("button", { name: /report\.csv/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Files (1)" }).click();
  await expect(panel(page).getByRole("listitem").filter({ hasText: "report.csv" })).toContainText("This file is no longer there.");
});

test("many files fold away, and nothing is wider than a phone", async ({ admin: page, server }) => {
  const { ada, chat, making } = await setup(page, server);
  await ada.call("projects.create", { name: "Garden" });
  await ada.call("workspaces.create", { kind: "scratch", name: "Website" });
  await page.setViewportSize({ width: 320, height: 720 });
  const id = await chat();
  await wideLetters(page);
  const long = "a-very-long-name-without-any-space-in-it-that-goes-on-and-on-for-the-whole-year-2026.csv";
  await making({ [long]: table, "out/chart.png": png, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`part ${n}.txt`, "x"])) }, `See \`${long}\`.`);
  const cards = reply(page).getByRole("list", { name: "Files" }).getByRole("listitem");
  await expect(cards).toHaveCount(6);
  await fits(page);
  await reply(page).getByRole("button", { name: "2 more files" }).click();
  await expect(cards).toHaveCount(8);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await fits(page);
    await page.getByRole("button", { name: "Files (8)" }).click();
    await expect(panel(page).getByRole("listitem")).toHaveCount(8);
    await fits(page);
    await panel(page).getByRole("button", { name: `Keep: ${long}` }).click();
    await page.getByRole("radio", { name: /A folder of a workspace/ }).check();
    await fits(page);
    await page.keyboard.press("Escape");
    await panel(page).getByRole("button", { name: long, exact: true }).click();
    await expect(panel(page).getByRole("region", { name: long })).toContainText("month,rain");
    await fits(page);
    await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  }

  // The panel covers the message box here, so it makes way for it.
  await cards.getByRole("button", { name: `Open: ${long}` }).click();
  await panel(page).getByRole("button", { name: /^Attach to my message/ }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(".composer")).toContainText(long);
  expect((await ada.call("files.list", { conversationId: id })).files).toHaveLength(8);
});

test("agent work that goes on from a chat takes its files along, unless the person does not want them", async ({ admin: page, server }) => {
  const { ada, chat, making } = await setup(page, server);
  const { id: workspaceId } = await ada.call("workspaces.create", { kind: "scratch", name: "Website" });
  const id = await chat();
  await ada.call("conversations.update", { id, title: "Rain" });
  const goOn = async () => {
    await page.goto(`http://localhost:${server.port}/#/c/${id}`);
    await page.getByRole("listitem").filter({ hasText: "Rain" }).last().getByRole("button").click();
    await page.getByRole("menuitem", { name: "Continue as agent work" }).click();
    await page.getByRole("dialog").getByLabel("Workspace").selectOption({ label: "Website" });
  };
  const start = async () => { await page.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click(); await expect(page.getByRole("dialog")).toHaveCount(0); };
  await making({}, "Nothing yet.");
  await expect(page.getByText("Nothing yet.")).toBeVisible();
  await goOn();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Continue", exact: true })).not.toHaveAttribute("aria-disabled");
  await expect(page.getByRole("checkbox", { name: /Copy the/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await making({ "a.csv": table, "b.csv": table, "c.csv": table }, "Three.");
  await expect(page.getByRole("button", { name: "Files (3)" })).toBeVisible();
  await expect(page.getByText("Three.")).toBeVisible();
  // The agent work begins with a summary of the chat.
  server.model.script = () => ({ text: "It rained in May." });
  const files = async () => (await ada.call("workspaces.files", { id: workspaceId, path: "" })).map((entry) => entry.name);
  await goOn();
  await page.getByRole("checkbox", { name: "Copy the 3 files into the workspace" }).uncheck();
  await start();
  expect(await files()).toEqual([]);
  await goOn();
  await expect(page.getByRole("checkbox", { name: "Copy the 3 files into the workspace" })).toBeChecked();
  await expect(page.getByRole("dialog")).toContainText("The copies go into the folder from-chat.");
  await start();
  expect(await files()).toEqual(["from-chat"]);

  // A file that agent work writes is shown too, and stays with the workspace.
  const work = await ada.call("conversations.create", { kind: "agent", workspaceId, mode: "accept-edits" });
  server.model.script = (request) => (last(request)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path: "/workspace/notes.md", content: "# Notes\n" } }] });
  await page.goto(`http://localhost:${server.port}/#/c/${work.id}`);
  await send(page, "write notes");
  await reply(page).getByRole("button", { name: "Open: notes.md" }).click();
  await expect(panel(page).getByRole("region", { name: "notes.md" })).toContainText("# Notes");
  await panel(page).getByRole("button", { name: "All files" }).click();
  await expect(panel(page)).toContainText("Files in the workspace stay there when this conversation is deleted.");
  // Agent work has the most buttons at the top.
  await ada.call("files.keep", { conversationId: work.id, id: (await ada.call("files.list", { conversationId: work.id })).files[0]?.id as string, to: { panel: true } });
  await expect(page.getByRole("button", { name: /^Side panel: / })).toBeVisible();
  await wideLetters(page);
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 720 });
    await fits(page);
  }
  await panel(page).getByRole("button", { name: "Close the side panel" }).click();
  await page.setViewportSize({ width: 320, height: 720 });
  await fits(page);
});
