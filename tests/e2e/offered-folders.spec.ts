import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { confirmPassword, expect, password, send, test as base } from "./helpers.ts";

/** A server beside whose own folders some of its machine's are mounted. */
const test = base.extend<{ machine: string }>({
  // oxlint-disable-next-line no-empty-pattern
  machine: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), "nh-machine-"));
    for (const path of ["papers/drafts", "music", "old"]) mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, "papers/letter.md"), "Dear Bob,\nsee you on Monday.\n");
    writeFileSync(join(root, "music/list.txt"), "One song\n");
    await use(root);
  },
  server: async ({ machine }, use) => {
    const server = await startTestServer({ model: new FakeModel(() => ({ text: "Hello from the model." })), env: { NH_OFFERED_DIR: machine } });
    await use(server);
    await server.stop();
  },
});

const whereTheyAre = "Files are changed where they are.";
const part = (page: Page) => page.getByRole("region", { name: "Folders of the server's machine", exact: true });
const row = (page: Page, name: string) => part(page).getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
const access = (page: Page, name: string) => row(page, name).getByRole("combobox");
const place = (page: Page) => page.getByRole("group", { name: "Where this session belongs and works" });
const asksPassword = (page: Page) => page.getByRole("heading", { name: "Enter your password" });
const visit = (page: Page, server: TestServer, screen: string) => page.goto(`http://localhost:${server.port}/#/${screen}`);
async function client(server: TestServer): Promise<TestClient> {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}
/** Offers folders to Ada alone. */
async function offered(server: TestServer, ...folders: { name: string; writable: boolean }[]): Promise<TestClient> {
  const ada = await client(server);
  const { id } = (await ada.call("server.info", {})).user;
  for (const folder of folders) await ada.confirmed("folders.save", { ...folder, people: [id] });
  return ada;
}
const makeEntry = (ada: TestClient, name: string) => ada.call("workspaces.create", { kind: "offered", name, offered: name });
async function chooseLocation(page: Page, name: string | RegExp): Promise<void> {
  await place(page).getByRole("button", { name: /^Location:/ }).click();
  await page.getByRole("menuitemradio", { name }).click();
}
/** Pictures at each width, light and dark, with nothing cut off. The letters are the wide ones that other systems have. */
async function fits(page: Page, name: string, shown: () => Locator): Promise<void> {
  await page.locator("html").evaluate((root) => root.style.setProperty("--sans", 'Verdana, "DejaVu Sans", sans-serif'));
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(200);
      await shown().evaluate((element) => element.scrollIntoView());
      const cut = await shown().evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return [element, ...element.querySelectorAll("*")].filter((each) => {
          const box = each.getBoundingClientRect();
          return box.width > 1 && (box.left < left - 1 || box.right > right + 1 || (!["INPUT", "SELECT"].includes(each.tagName) && each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0));
        }).map((each) => each.outerHTML.slice(0, 160));
      });
      expect(cut, `${name} at ${width} pixels`).toEqual([]);
      expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${name} at ${width} pixels`).toBe(true);
      await page.screenshot({ path: `test-results/offered-${name}-${width}-${colorScheme}.png` });
    }
  }
}

test("the administrator offers a folder, works in it, and the file on the machine is changed", async ({ admin: page, server, script, machine }) => {
  await visit(page, server, "settings/server");
  await expect(part(page)).toContainText("Work can happen in these folders themselves. Files are changed where they are.");
  await expect(part(page)).toContainText("What the assistant reads here goes to the model you use.");
  await expect(part(page)).toContainText("each file the assistant changed can be put back for 30 days");
  await expect(row(page, "papers")).toContainText("Ready");
  await expect(access(page, "papers")).toHaveValue("off");
  // Being an administrator gives no access by itself.
  await visit(page, server, "agent");
  await place(page).getByRole("button", { name: "Location: Server" }).click();
  await expect(page.getByRole("menuitemradio", { name: /This computer/ })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: /papers/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await visit(page, server, "settings/server");
  await access(page, "papers").selectOption({ label: "May change" });
  await expect(row(page, "papers")).toContainText("Choose at least one person.");
  await row(page, "papers").getByRole("button", { name: "Save" }).click({ force: true });
  await expect(asksPassword(page)).toBeHidden();
  await row(page, "papers").getByRole("checkbox", { name: "ada" }).check();
  await row(page, "papers").getByRole("button", { name: "Save" }).click();
  await expect(asksPassword(page)).toBeVisible();
  await confirmPassword(page);
  await expect(row(page, "papers").getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(access(page, "papers")).toHaveValue("change");

  await visit(page, server, "agent");
  await place(page).getByRole("button", { name: "Location: Server" }).click();
  await expect(page.getByRole("menuitemradio", { name: /^On the server: papers/ })).toContainText(whereTheyAre);
  await page.getByRole("menuitemradio", { name: /^On the server: papers/ }).click();
  await expect(place(page).getByRole("button", { name: "Location: On the server: papers" })).toBeVisible();
  await expect(place(page).getByRole("button", { name: /^Workspace:/ })).toHaveCount(0);
  await expect(page.locator(".new-chat")).toContainText(whereTheyAre);
  await expect(page.getByRole("radio", { name: /^Ask/ })).toBeChecked();
  // It is not trusted before somebody says so.
  const trust = page.getByRole("region", { name: "Do you trust what is in this workspace?" });
  await trust.getByRole("button", { name: "Trust this workspace" }).click();
  await expect(trust).toHaveCount(0);

  const letter = join(machine, "papers/letter.md");
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Corrected." } : { calls: [{ name: "edit", args: { path: "letter.md", old_text: "Monday", new_text: "Tuesday" } }] }));
  await send(page, "It is Tuesday");
  const card = page.getByRole("region", { name: "Waiting for you" });
  await expect(card).toContainText("Tuesday");
  expect(readFileSync(letter, "utf8")).toContain("Monday");
  await card.getByRole("button", { name: /^allow/i }).first().click();
  await expect(page.getByRole("article").getByText("Corrected.")).toBeVisible();
  expect(readFileSync(letter, "utf8")).toBe("Dear Bob,\nsee you on Tuesday.\n");

  // One file goes back by itself, and never all of them.
  await page.getByRole("button", { name: /^Changes:/ }).click();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect(panel.locator("details.change")).toContainText("+see you on Tuesday.");
  await fits(page, "changes", () => panel.locator(".panel-body"));
  await page.getByRole("button", { name: "Go back to before this message" }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await expect(dialog.getByRole("radio", { name: /^Conversation only/ })).toBeChecked();
  await expect(dialog).toContainText("In this folder, put single files back under Changes.");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const putBack = async (look = async () => {}) => {
    await panel.getByRole("button", { name: "Put back" }).click();
    await expect(dialog).toContainText("letter.md goes back to what it was before the assistant changed it. This counts for everyone who uses the folder.");
    await look();
    await dialog.getByRole("button", { name: "Put back" }).click();
    await expect(dialog).toHaveCount(0);
  };
  writeFileSync(letter, "Dear Bob,\nby somebody else\n");
  await putBack(() => fits(page, "put-back", () => dialog));
  await expect(page.getByText("This file has changed since. Undo would lose that.")).toBeVisible();
  expect(readFileSync(letter, "utf8")).toBe("Dear Bob,\nby somebody else\n");
  writeFileSync(letter, "Dear Bob,\nsee you on Tuesday.\n");
  await putBack();
  await expect(panel).toContainText("Nothing yet.");
  expect(readFileSync(letter, "utf8")).toBe("Dear Bob,\nsee you on Monday.\n");
});

test("the entry of a folder says what it is, and removing it leaves every file where it was", async ({ admin: page, server, machine }) => {
  const ada = await offered(server, { name: "papers", writable: true });
  await ada.call("workspaces.create", { kind: "scratch", name: "Plain" });
  await makeEntry(ada, "papers");
  await visit(page, server, "workspaces");
  const listed = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "papers" }) });
  await expect(listed).toContainText("Folder of the server's machine");
  await expect(listed).toContainText("May change");
  await expect(listed).not.toContainText(/\d (bytes|KB|MB|B)\b/);
  await expect(page.locator(".screen-body")).toContainText("which others may use too");
  await listed.getByRole("link", { name: "papers" }).click();
  const body = page.locator(".screen-body");
  await expect(body).toContainText("Folder of the server's machine");
  await expect(body).toContainText("May change");
  await expect(page.getByRole("meter")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^letter\.md/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download everything" })).toHaveCount(0);
  await page.getByRole("button", { name: /^letter\.md/ }).click();
  await expect(page.getByRole("button", { name: "Download", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toContainText("Only the entry here goes away. The files stay where they are. Conversations that used it stay, but cannot go on.");
  await expect(dialog).not.toContainText(/delete/i);
  await page.screenshot({ path: "test-results/offered-remove.png" });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("link", { name: "Plain" })).toBeVisible();
  await expect(page.getByRole("link", { name: "papers" })).toHaveCount(0);
  expect(readFileSync(join(machine, "papers/letter.md"), "utf8")).toBe("Dear Bob,\nsee you on Monday.\n");
  expect(existsSync(join(machine, "papers/drafts"))).toBe(true);
  // One of the server's own is told apart as before.
  await page.getByRole("link", { name: "Plain" }).click();
  await expect(page.getByRole("meter")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Download everything" })).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("Every file in it is deleted from the server");
});

test("a person changes files in a folder of the machine and undoes it, and changes none that is only for reading", async ({ admin: page, server, machine }) => {
  const ada = await offered(server, { name: "papers", writable: true });
  const { id } = await makeEntry(ada, "papers");
  await visit(page, server, `workspaces/${id}`);
  await page.getByRole("button", { name: "Actions for letter.md" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect.poll(() => existsSync(join(machine, "papers/letter.md"))).toBe(false);
  await expect(page.getByRole("button", { name: /^letter\.md/ })).toHaveCount(0);
  await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /^letter\.md/ })).toBeVisible();
  expect(readFileSync(join(machine, "papers/letter.md"), "utf8")).toBe("Dear Bob,\nsee you on Monday.\n");

  await ada.confirmed("folders.save", { name: "papers", writable: false, people: [(await ada.call("server.info", {})).user.id] });
  await expect(page.getByText("This folder is only for reading.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New file" })).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for letter.md" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Open", "History", "Download"]);
});

test("the storage page says that such files are neither exported nor deleted, to whoever may use them", async ({ admin: page, server }) => {
  const notDeleted = "Files in folders of the server's machine stay where they are.";
  await visit(page, server, "settings/storage");
  const shown = page.getByRole("main");
  await expect(page.getByRole("button", { name: "Delete everything" })).toBeVisible();
  await expect(shown).not.toContainText("folders of the server's machine");
  await offered(server, { name: "papers", writable: true });
  await expect(shown).toContainText("Folders of the server's machine are not in it either: only single files can be downloaded there.");
  await expect(shown).toContainText(notDeleted);
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.locator("dialog[open]")).toContainText(notDeleted);
});

test("git is left to the machine that keeps the folder", async ({ admin: page, server }) => {
  const ada = await offered(server, { name: "papers", writable: true });
  // Git runs only in the sandbox, which this computer may not have: this stands in for it.
  const manager = server.core.services.workspaceManager;
  const describe = manager.describe.bind(manager);
  manager.describe = async (who, id) => ({ ...(await describe(who, id)), git: { branch: "main", changed: 0, ahead: 0, behind: 0 } });
  const { id } = await makeEntry(ada, "papers");
  await visit(page, server, `workspaces/${id}`);
  const git = page.getByRole("region", { name: "Git", exact: true });
  await expect(git.getByRole("button", { name: "Branch: main" })).toHaveAttribute("aria-disabled", "true");
  await expect(git).toContainText("Use git on the machine where this folder is kept.");
  for (const name of ["Fetch", "Pull", "Push"]) await expect(git.getByRole("button", { name })).toHaveCount(0);
});

test("work goes to a folder of the machine only when it is chosen", async ({ admin: page, server }) => {
  const ada = await offered(server, { name: "papers", writable: true }, { name: "music", writable: false });
  await ada.call("workspaces.create", { kind: "scratch", name: "Plain" });
  await makeEntry(ada, "papers");
  await visit(page, server, "agent");
  // It was used last, and is still not taken without a word.
  await expect(place(page).getByRole("button", { name: "Location: Server" })).toBeVisible();
  await place(page).getByRole("button", { name: "Workspace: Plain" }).click();
  await expect(page.getByRole("menuitemradio", { name: /A new empty workspace/ })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "papers" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await place(page).getByRole("button", { name: /^Location:/ }).click();
  await expect(page.getByRole("menuitemradio", { name: /^On the server: music/ })).toContainText("For reading only.");
  await page.getByRole("menuitemradio", { name: /^On the server: music/ }).click();
  await expect(page.locator(".new-chat")).toContainText("For reading only.");
  await expect(page.locator(".new-chat")).not.toContainText(whereTheyAre);
  await chooseLocation(page, /^Server/);
  await expect(place(page).getByRole("button", { name: "Workspace: Plain" })).toBeVisible();

  // What was chosen while a folder was still being opened counts.
  const manager = server.core.services.workspaceManager;
  const gate = Promise.withResolvers<void>();
  const open = manager.createOffered.bind(manager);
  const [listed] = (await ada.call("workspaces.list", {})).filter((each) => each.offered?.name === "music");
  await ada.call("workspaces.delete", { id: listed?.id as string });
  manager.createOffered = async (...given) => { await gate.promise; return open(...given); };
  await chooseLocation(page, /^On the server: music/);
  await chooseLocation(page, /^Server/);
  gate.resolve();
  await expect.poll(async () => (await ada.call("workspaces.list", {})).length).toBe(3);
  await page.waitForTimeout(300);
  await expect(place(page).getByRole("button", { name: "Workspace: Plain" })).toBeVisible();

  // A job says where its files are too.
  await visit(page, server, "jobs");
  await page.getByRole("button", { name: "Start a job" }).click();
  const dialog = page.locator("dialog[open]");
  const choice = dialog.getByRole("combobox", { name: "Workspace" });
  await expect(choice.locator("option:checked")).toHaveText("Plain");
  await choice.selectOption({ label: "papers" });
  await expect(dialog).toContainText(whereTheyAre);
  // A chat has no such choice.
  await visit(page, server, "");
  await place(page).getByRole("button", { name: "Location: Server" }).click();
  await expect(page.getByRole("menuitemradio", { name: /This computer/ })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: /papers/ })).toHaveCount(0);
});

test("a folder that is away, empty or not to be written says so, and one person less is told at once", async ({ admin: page, server, machine }) => {
  const ada = await offered(server, { name: "papers", writable: true });
  const { id } = await makeEntry(ada, "papers");
  await visit(page, server, "settings/server");
  await access(page, "old").selectOption({ label: "Read only" });
  await expect(row(page, "old")).toContainText("This folder is empty. If that is wrong, check the path in the command that starts the container.");
  await row(page, "old").getByRole("button", { name: "Cancel" }).click();
  await expect(access(page, "old")).toHaveValue("off");
  // It is gone between looking and saving.
  await access(page, "music").selectOption({ label: "Read only" });
  await row(page, "music").getByRole("checkbox", { name: "ada" }).check();
  renameSync(join(machine, "music"), join(machine, ".music"));
  await row(page, "music").getByRole("button", { name: "Save" }).click();
  await confirmPassword(page);
  await expect(row(page, "music")).toContainText("The folder is not there. Is it still mounted?");
  await expect(access(page, "music")).toHaveValue("read");

  renameSync(join(machine, "papers"), join(machine, ".papers"));
  await page.reload();
  await expect(row(page, "papers")).toContainText("The folder is not there. Is it still mounted?");
  await expect(row(page, "music")).toHaveCount(0);
  await visit(page, server, "agent");
  await place(page).getByRole("button", { name: /^Location:/ }).click();
  const away = page.getByRole("menuitemradio", { name: /^On the server: papers/ });
  await expect(away).toContainText("The folder is not there. Is it still mounted?");
  await expect(away).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await visit(page, server, `workspaces/${id}`);
  const entry = page.getByRole("region", { name: "Workspaces", exact: true });
  await expect(entry).toContainText("The folder is not there. Is it still mounted?");
  await expect(entry).not.toContainText(whereTheyAre);
  renameSync(join(machine, ".papers"), join(machine, "papers"));

  // The page follows when it is offered no more.
  await ada.confirmed("folders.save", { name: "papers", writable: true, people: [] });
  await expect(entry).toContainText("That folder no longer exists.");
  await expect(entry).not.toContainText(/Read only|For reading only/);
  expect(readdirSync(join(machine, "papers")).sort()).toEqual(["drafts", "letter.md"]);
});

test("without a folder the settings show how to mount one", async ({ admin: page, server, machine }) => {
  for (const name of ["papers", "music", "old"]) renameSync(join(machine, name), join(machine, `.${name}`));
  await visit(page, server, "settings/server");
  await expect(part(page)).toContainText(`No folder is mounted yet. Add a line such as -v /volume1/papers:${machine}/papers to the command that starts the container, then start it again.`);
  await expect(part(page).getByRole("combobox")).toHaveCount(0);
});

test("nothing is cut off on a phone or a wide window, in light and dark", async ({ admin: page, server, machine }) => {
  const long = "Papers-of-the-whole-family-since-nineteen-hundred-and-eighty-four";
  mkdirSync(join(machine, long));
  writeFileSync(join(machine, long, "AGENTS.md"), "Be brief.\n");
  const ada = await offered(server, { name: "papers", writable: true }, { name: long, writable: true }, { name: "music", writable: false });
  await ada.confirmed("users.create", { username: "bob-with-a-rather-long-name", password, role: "member" });
  await makeEntry(ada, "papers");
  const { id } = await makeEntry(ada, long);
  renameSync(join(machine, "music"), join(machine, ".music"));
  await visit(page, server, "settings/server");
  await expect(row(page, long).getByRole("checkbox")).toHaveCount(2);
  await access(page, "old").selectOption({ label: "May change" });
  await fits(page, "settings", () => part(page));
  await visit(page, server, "agent");
  await chooseLocation(page, new RegExp(`^On the server: ${long}`));
  await expect(page.getByRole("button", { name: "Trust this workspace" })).toBeVisible();
  await fits(page, "agent", () => page.locator(".new-chat-inner > .trust"));
  await page.setViewportSize({ width: 320, height: 760 });
  await place(page).getByRole("button", { name: /^Location:/ }).click();
  await expect(page.getByRole("menu", { name: "Location" })).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(200);
  await page.screenshot({ path: "test-results/offered-location-320.png" });
  await page.keyboard.press("Escape");
  await visit(page, server, `workspaces/${id}`);
  await expect(page.getByRole("button", { name: /^AGENTS\.md/ })).toBeVisible();
  await fits(page, "workspace", () => page.getByRole("region", { name: "Workspaces", exact: true }));
});

test("an item is kept only in a folder that may be changed, and the others say why not", async ({ admin: page, server, machine }) => {
  const ada = await offered(server, { name: "papers", writable: true }, { name: "music", writable: false });
  await makeEntry(ada, "music");
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello from the model.")).toBeVisible();
  await ada.call("panel.create", { conversationId: /#\/c\/([^/]+)/.exec(page.url())?.[1] as string, type: "code", language: "text", title: "letter", content: "Dear Cleo," });
  const dialog = page.getByRole("dialog", { name: "Keep letter" });
  const open = async () => { await page.getByRole("button", { name: "More for letter" }).click(); await page.getByRole("menuitem", { name: "Keep in…" }).click(); };
  await open();
  await expect(dialog).toContainText("There is no project and no workspace yet that you can keep files in.");
  await page.keyboard.press("Escape");

  await makeEntry(ada, "papers");
  await open();
  const choice = dialog.getByLabel("Workspace", { exact: true });
  await expect(choice.locator("option:checked")).toHaveText("papers");
  await expect(choice.locator("option", { hasText: "music" })).toHaveText("music: Read only");
  await expect(choice.locator("option", { hasText: "music" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(page.getByText("Kept as letter.txt in papers.")).toBeVisible();
  expect(readFileSync(join(machine, "papers/letter.txt"), "utf8")).toBe("Dear Cleo,");
  expect(readdirSync(join(machine, "music"))).toEqual(["list.txt"]);
  ada.close();
});
