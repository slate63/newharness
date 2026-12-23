import type { Page } from "@playwright/test";
import { unifiedDiff } from "../../packages/core/src/tools/files.ts";
import { Checkpoints } from "../../packages/core/src/workspace/checkpoints.ts";
import type { FileChange } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeReply } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { wideLetters } from "./making.ts";

const notHere = "This server cannot take snapshots. This is what the assistant wrote with its own tools. It cannot be undone here.";
const nothingYet = "Nothing yet. What the assistant changes appears here.";
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const button = (page: Page) => page.getByRole("button", { name: /^Changes:/ });
const file = (page: Page, path: string) => panel(page).locator("details.change").filter({ has: page.locator("summary", { hasText: path }) });
const undo = (page: Page) => panel(page).getByRole("button", { name: "Undo changes" });
/** Whether snapshots can be taken is a matter of the computer, so the test says it. */
const sandboxIs = (server: TestServer, available: boolean): void => { server.core.services.sandbox = () => (available ? { available } : { available, reason: "This computer cannot confine programs." }); };
/** What is wider than its place. A diff may be: it scrolls by itself. */
const tooWide = `[document.documentElement, ...document.querySelectorAll(".panel-body, .panel-head, .change > summary, dialog[open], dialog[open] .radio-card")].filter((each) => each.scrollWidth > each.clientWidth).map((each) => each.className || each.tagName)`;

/** Pictures in light and dark, wide and on a narrow phone with the widest letters. */
async function look(page: Page, name: string): Promise<void> {
  await wideLetters(page);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      expect(await page.evaluate(tooWide), `${name} at ${width} pixels`).toEqual([]);
      await page.screenshot({ path: `test-results/changes-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  // The panel gives back the step it took in the history of a narrow window. On its way there the browser breaks off a reload.
  await expect.poll(() => page.evaluate("history.state?.layers ?? 0")).toBe(0);
}

/** A conversation of agent work that may write files without a question, open in the page. */
async function agent(page: Page, server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const workspace = await ada.call("workspaces.create", { kind: "scratch", name: "Papers" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits" });
  const store = server.core.services.spaces.get((await ada.call("server.info", {})).user.id).storeFor(id);
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  return {
    id, store,
    /** As the tool records it, without a model that has to say it all. */
    wrote: (path: string, before: string, after: string) => store.append(id, "tool", { callId: "x", name: "write", ok: true, text: "", summary: "", detail: { path: `/workspace/${path}`, diff: unifiedDiff(path, before, after), created: before === "" } }),
    /** Looks again after the test changed what the server knows. */
    again: async () => { await page.reload(); await button(page).click(); },
  };
}
const writes = (script: (script: (request: { messages: { role: string }[] }) => FakeReply) => void, path: string, content: string): void =>
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path, content } }] }));

test("without snapshots, what the assistant wrote is listed with the reason why it stays", async ({ admin: page, server, script }) => {
  sandboxIs(server, false);
  const { wrote, again } = await agent(page, server);
  await expect(button(page)).toHaveAccessibleName("Changes: 0 files changed");
  await button(page).click();
  await expect(panel(page).getByText(nothingYet)).toBeVisible();
  await expect(panel(page).getByText(notHere)).toHaveCount(0);

  writes(script, "letters/hello.txt", "good morning\n");
  await send(page, "write it");
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  await expect(button(page)).toHaveAccessibleName("Changes: 1 file changed");
  await expect(button(page).locator(".button-count")).toHaveText("1");
  await expect(panel(page).getByText(notHere)).toBeVisible();
  await expect(panel(page).getByText(nothingYet)).toHaveCount(0);
  await expect(file(page, "letters/hello.txt").locator("summary")).toContainText("New");
  await expect(file(page, "letters/hello.txt").getByRole("region", { name: "Changes in: letters/hello.txt" })).toContainText("+good morning");
  await expect(undo(page)).toHaveCount(0);
  await look(page, "one");

  wrote("a-folder-with-a-long-name/and-another-one-in-it/minutes-of-the-meeting-in-december.md", "one\ntwo\n", "one\nthree\n");
  await again();
  await expect(button(page)).toHaveAccessibleName("Changes: 2 files changed");
  await expect(undo(page)).toHaveCount(0);
  await look(page, "two");
});

test("a file whose changes are too much to send has its counts and says so", async ({ admin: page, server }) => {
  sandboxIs(server, false);
  const { wrote, again } = await agent(page, server);
  for (let index = 0; index < 17; index++) wrote(`big-${index}.txt`, "", `${"x".repeat(38_000)}\n`.repeat(5));
  wrote("empty.txt", "", "");
  await again();
  await expect(button(page)).toHaveAccessibleName("Changes: 18 files changed");
  const last = file(page, "big-16.txt");
  await last.locator("summary").click();
  await expect(last.getByText("Too large to show here.")).toBeVisible();
  await expect(last.locator("summary")).toContainText("5 lines added, 0 removed");
  await expect(last.locator(".diff")).toHaveCount(0);
  await expect(file(page, "big-0.txt").getByText("Too large to show here.")).toHaveCount(0);
  await file(page, "empty.txt").locator("summary").click();
  await expect(file(page, "empty.txt").getByText("No lines were added or removed.")).toBeVisible();
});

test("where files cannot go back, only the conversation is offered to, and it does", async ({ admin: page, server, script }) => {
  sandboxIs(server, false);
  const { again } = await agent(page, server);
  const back = page.getByRole("button", { name: "Go back to before this message" });
  const dialog = page.locator("dialog[open]");
  await send(page, "only talk");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await back.click();
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await expect(dialog).toContainText("No earlier files are kept here, so only the conversation can go back.");
  await expect(dialog).not.toContainText("Nothing yet");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  writes(script, "hello.txt", "good morning\n");
  await send(page, "write it");
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  await expect(button(page)).toHaveAccessibleName("Changes: 1 file changed");
  await back.last().click();
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await expect(dialog.getByRole("radio", { name: /^Conversation only/ })).toBeChecked();
  await expect(dialog).toContainText(notHere);
  await look(page, "rewind");
  await dialog.getByRole("button", { name: "Go back" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("article").getByText("Written.")).toHaveCount(0);
  await expect(box(page)).toHaveValue("write it");
  // The list belongs to the branch that is read.
  await expect(button(page)).toHaveAccessibleName("Changes: 0 files changed");
  await again();
  await expect(panel(page).getByText(nothingYet)).toBeVisible();
});

test("answering again takes what the earlier answer wrote off the list", async ({ admin: page, server, script }) => {
  sandboxIs(server, false);
  await agent(page, server);
  writes(script, "hello.txt", "good morning\n");
  await send(page, "write it");
  await expect(button(page)).toHaveAccessibleName("Changes: 1 file changed");
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  script(() => ({ text: "Only words." }));
  await page.getByRole("button", { name: "Answer again", exact: true }).click();
  await expect(page.getByRole("article").getByText("Only words.")).toBeVisible();
  await expect(button(page)).toHaveAccessibleName("Changes: 0 files changed");
});

test("each reason why there are no snapshots has its sentence", async ({ admin: page, server }) => {
  sandboxIs(server, true);
  const { id, store, wrote, again } = await agent(page, server);
  const { id: eventId } = store.append(id, "user", { text: "go", attachments: [] });
  const missed = (why: "too-large" | "failed", reason: string) => store.update(id, { missedSnapshots: [{ eventId, missed: why, reason }] });
  store.db.run("UPDATE events SET at = ? WHERE id = ?", new Date(Date.now() - 31 * 86_400_000).toISOString(), eventId);
  await again();
  await expect(panel(page).getByText("The snapshots of this conversation are over 30 days old and gone.")).toBeVisible();
  missed("too-large", "");
  await again();
  // Commands may have changed something that nobody noted.
  await expect(panel(page).getByText("The workspace is larger than 2 GB, so there are no snapshots. Changes by commands are not in this list.")).toBeVisible();
  await expect(panel(page).getByText(nothingYet)).toHaveCount(0);
  wrote("a.txt", "", "a\n");
  missed("failed", "no space left on the disk");
  await again();
  await expect(panel(page).getByText("No snapshot could be taken: no space left on the disk")).toBeVisible();
  await expect(file(page, "a.txt")).toBeVisible();
  await expect(undo(page)).toHaveCount(0);
});

test("with snapshots a file can be put back, and the list says since when it counts", async ({ admin: page, server }) => {
  sandboxIs(server, true);
  const { id, store, again } = await agent(page, server);
  // Git runs only in the sandbox, which this computer may not have: these stand in for it.
  const { changes: realChanges, restoreFile } = Checkpoints.prototype;
  const change = (path: string, over: Partial<FileChange> = {}): FileChange => ({ path, status: "modified", added: 1, removed: 0, binary: false, diff: "@@ -0,0 +1 @@\n+by a command\n", ...over });
  let list = [change("made.txt"), change("run.sh", { added: 0, diff: "" })];
  Checkpoints.prototype.changes = async () => list;
  Checkpoints.prototype.restoreFile = async (_snapshot, path) => { list = list.filter((each) => each.path !== path); };
  try {
    store.append(id, "user", { text: "one", attachments: [] });
    const { id: eventId } = store.append(id, "user", { text: "two", attachments: [] });
    const year = new Date().getFullYear() - 1;
    store.db.run("UPDATE events SET at = ? WHERE id = ?", new Date(year, 11, 3, 12).toISOString(), eventId);
    store.db.run("INSERT INTO checkpoints VALUES (?, ?, ?, ?)", eventId, id, "a".repeat(40), new Date().toISOString());
    await again();
    await expect(panel(page).getByText(`Since December 3, ${year}.`)).toBeVisible();
    await expect(button(page)).toHaveAccessibleName("Changes: 2 files changed");
    await file(page, "run.sh").locator("summary").click();
    await expect(file(page, "run.sh").getByText("Only the file's settings changed.")).toBeVisible();
    await file(page, "made.txt").locator("summary").click();
    await look(page, "snapshots");
    await undo(page).first().click();
    await page.locator("dialog[open]").getByRole("button", { name: "Undo changes" }).click();
    await expect(button(page)).toHaveAccessibleName("Changes: 1 file changed");
    await expect(file(page, "made.txt")).toHaveCount(0);
    await page.getByRole("button", { name: "Go back to before this message" }).last().click();
    await expect(page.locator("dialog[open]").getByRole("radio")).toHaveCount(3);
  } finally {
    Object.assign(Checkpoints.prototype, { changes: realChanges, restoreFile });
  }
});
