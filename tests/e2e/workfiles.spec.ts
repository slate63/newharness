import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, test } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

const dialog = (page: Page) => page.locator("dialog[open]").last();
const row = (page: Page, name: string) => page.locator(".file-list li").filter({ has: page.getByText(name, { exact: true }) });
const toast = (page: Page, text: string) => page.locator(".toast").filter({ hasText: text });
async function choose(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

/** A workspace with these files, open on its own page. */
async function shop(page: Page, server: TestServer, files: Record<string, string>) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const { id } = await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const at = (path: string) => join(services.workspaceManager.folder(space, id), path);
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); }
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await expect(page.getByRole("heading", { name: "Shop", level: 1 })).toBeVisible();
  return { ada, id, at, services };
}
/** Drops files with these names, each holding its own name. */
async function drop(page: Page, target: Locator, names: string[]): Promise<void> {
  const dataTransfer = await page.evaluateHandle((all) => {
    const data = new DataTransfer();
    for (const name of all) data.items.add(new File([name], name));
    return data;
  }, names);
  for (const type of ["dragenter", "dragover", "drop"]) await target.dispatchEvent(type, { dataTransfer });
}
async function look(page: Page, name: string): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(250);
      await fits(page);
      await page.screenshot({ path: `test-results/workfiles-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("a file is made, renamed, moved and deleted, and each can be undone", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "src/app.ts": "start();\n" });
  await page.getByRole("button", { name: "New file" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("notes.md");
  await dialog(page).getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("region", { name: "notes.md" })).toBeVisible();
  expect(readFileSync(at("notes.md"), "utf8")).toBe("");

  // The same name again is refused, and what is there stays.
  await page.getByRole("button", { name: "New file" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("notes.md");
  await dialog(page).getByRole("button", { name: "Create" }).click();
  await expect(dialog(page)).toContainText("There is already a file with that name.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "New folder" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("docs");
  await dialog(page).getByRole("button", { name: "Create" }).click();
  await expect(row(page, "docs")).toBeVisible();

  await choose(page, "notes.md", "Rename");
  await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("notes.md");
  await dialog(page).getByLabel("Name", { exact: true }).fill("plan.md");
  await dialog(page).getByRole("button", { name: "Rename" }).click();
  await expect(row(page, "plan.md")).toBeVisible();
  await expect(row(page, "notes.md")).toHaveCount(0);
  // The open file goes along.
  await expect(page.getByRole("region", { name: "plan.md" })).toBeVisible();
  await toast(page, "Renamed notes.md to plan.md.").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "notes.md")).toBeVisible();
  await expect(page.getByRole("region", { name: "notes.md" })).toBeVisible();

  await choose(page, "notes.md", "Move");
  await expect(dialog(page).getByRole("button", { name: "Move here" })).toHaveAttribute("aria-disabled", "true");
  await dialog(page).getByRole("button", { name: "docs" }).click();
  await dialog(page).getByRole("button", { name: "Move here" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page, "notes.md")).toHaveCount(0);
  expect(existsSync(at("docs/notes.md"))).toBe(true);
  await toast(page, "Moved notes.md to docs.").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "notes.md")).toBeVisible();
  expect(existsSync(at("docs/notes.md"))).toBe(false);

  await choose(page, "notes.md", "Delete");
  await expect(row(page, "notes.md")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "notes.md" })).toHaveCount(0);
  expect(existsSync(at("notes.md"))).toBe(false);
  await toast(page, "Deleted notes.md.").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "notes.md")).toBeVisible();
  expect(existsSync(at("notes.md"))).toBe(true);
});

test("the history of a file undoes a change, and brings back a deleted file by its name", async ({ admin: page, server }) => {
  const { ada, id, at } = await shop(page, server, { "a.txt": "one" });
  const { hash } = await ada.call("workspaces.file", { id, path: "a.txt" });
  await ada.call("workspaces.saveFile", { id, path: "a.txt", text: "two", base: hash as string });
  await choose(page, "a.txt", "History");
  await expect(dialog(page)).toContainText("Kept for 30 days.");
  await expect(dialog(page).getByRole("listitem")).toHaveCount(1);
  await expect(dialog(page).getByRole("listitem")).toContainText("Changed by you");
  await dialog(page).getByRole("button", { name: "Undo" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => readFileSync(at("a.txt"), "utf8")).toBe("one");

  // Somebody else changed it meanwhile.
  await ada.call("workspaces.saveFile", { id, path: "a.txt", text: "three", base: hash as string });
  writeFileSync(at("a.txt"), "four");
  await choose(page, "a.txt", "History");
  await dialog(page).getByRole("button", { name: "Undo" }).first().click();
  await expect(dialog(page)).toContainText("This file has changed since. Undo would lose that.");
  await dialog(page).getByRole("button", { name: "Close" }).click();

  await choose(page, "a.txt", "Delete");
  await toast(page, "Deleted a.txt.").getByRole("button", { name: "Dismiss" }).click();
  await expect(row(page, "a.txt")).toHaveCount(0);
  await page.getByRole("button", { name: "Deleted files" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("a.txt");
  await dialog(page).getByRole("button", { name: "Show its history" }).click();
  await dialog(page).getByRole("listitem").filter({ hasText: "Deleted by you" }).getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "a.txt")).toBeVisible();
  expect(readFileSync(at("a.txt"), "utf8")).toBe("four");
});

test("deleting a folder with files asks first, one with a repository is refused, and an empty one just goes", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "old/a.txt": "a", "old/deep/b.txt": "b", "vendor/lib/.git/config": "x", "vendor/c.txt": "c" });
  mkdirSync(at("empty"));
  await page.reload();
  await choose(page, "old", "Delete");
  await expect(dialog(page)).toContainText("Delete the folder and the 2 files in it?");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  expect(existsSync(at("old/a.txt"))).toBe(true);
  await choose(page, "old", "Delete");
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(row(page, "old")).toHaveCount(0);
  await toast(page, "Deleted old.").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "old")).toBeVisible();
  expect(readFileSync(at("old/deep/b.txt"), "utf8")).toBe("b");

  await choose(page, "vendor", "Delete");
  await expect(toast(page, "There is a Git repository in vendor/lib. Git keeps its own data there, so this folder cannot be deleted or moved here.")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  expect(existsSync(at("vendor/c.txt"))).toBe(true);

  await choose(page, "empty", "Delete");
  await expect(row(page, "empty")).toHaveCount(0);
});

test("what cannot be kept and what acts later is asked about, and nothing goes unsaid", async ({ admin: page, server }) => {
  const { at, services } = await shop(page, server, { ".mcp.json": "{}", "big/x.txt": "x", "large.bin": "" });
  writeFileSync(at("large.bin"), Buffer.alloc(50 * 1024 * 1024 + 1));
  writeFileSync(at("big/large.bin"), Buffer.alloc(50 * 1024 * 1024 + 1));
  await choose(page, ".mcp.json", "Rename");
  await dialog(page).getByLabel("Name", { exact: true }).fill("mcp.json");
  await dialog(page).getByRole("button", { name: "Rename" }).click();
  await expect(dialog(page)).toContainText("This file can make programs run or change what the assistant is told.");
  await look(page, "question");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  expect(existsSync(at(".mcp.json"))).toBe(true);
  await choose(page, ".mcp.json", "Delete");
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(toast(page, "Deleted .mcp.json.")).toBeVisible();
  await expect.poll(() => existsSync(at(".mcp.json"))).toBe(false);

  await choose(page, "large.bin", "Delete");
  await expect(dialog(page)).toContainText("Too large to undo. Delete for good?");
  await dialog(page).getByRole("button", { name: "Delete for good" }).click();
  await expect(toast(page, "Deleted large.bin for good.")).toBeVisible();
  await expect(toast(page, "Deleted large.bin for good.").getByRole("button", { name: "Undo" })).toHaveCount(0);
  // One question for both: the files in it, and that they cannot be kept.
  await choose(page, "big", "Delete");
  await expect(dialog(page)).toContainText("Delete the folder and the 2 files in it?");
  await expect(dialog(page)).toContainText("Too large to undo. Delete for good?");
  await dialog(page).getByRole("button", { name: "Delete for good" }).click();
  await expect(row(page, "big")).toHaveCount(0);

  // While a command runs nothing is asked.
  writeFileSync(at(".mcp.json"), "{}");
  await page.reload();
  services.workspaceManager.commandRuns = () => true;
  await choose(page, ".mcp.json", "Delete");
  await expect(toast(page, "A command is still running here. Stop it first.")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  expect(existsSync(at(".mcp.json"))).toBe(true);
});

test("files are added by dropping them on a folder and by the button, and ask before they replace any", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "src/one.txt": "old", "top.txt": "top" });
  await drop(page, row(page, "src"), ["one.txt", "two.txt", "three.txt"]);
  await expect(dialog(page)).toContainText("one.txt");
  await expect(dialog(page)).toContainText("There is already a file with that name.");
  await dialog(page).getByRole("button", { name: "Replace" }).click();
  await expect(toast(page, "Added 3 files to src.")).toBeVisible();
  expect(["one.txt", "two.txt", "three.txt"].map((name) => readFileSync(at(`src/${name}`), "utf8"))).toEqual(["one.txt", "two.txt", "three.txt"]);
  expect(existsSync(at("two.txt"))).toBe(false);

  // Beside the rows they go into the open folder.
  await row(page, "src").getByRole("button", { name: /^src/ }).click();
  await drop(page, row(page, "one.txt"), ["four.txt"]);
  await expect(row(page, "four.txt")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add files" }).click();
  await (await chooser).setFiles([{ name: "five.txt", mimeType: "text/plain", buffer: Buffer.from("5") }, { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("new") }]);
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, "five.txt")).toBeVisible();
  await expect(toast(page, "Added 1 file to src.")).toBeVisible();
  expect(readFileSync(at("src/one.txt"), "utf8")).toBe("one.txt");
});

test("a file above the limit is left out and the others go on", async ({ admin: page, server }) => {
  await shop(page, server, { "a.txt": "a" });
  // A file that large is only pretended, because its bytes are never read.
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    const video = new File(["x"], "video.mov");
    data.items.add(new File(["x"], "small.txt"));
    Object.defineProperty(video, "size", { value: 200 * 1024 * 1024 + 1 });
    const files = [...data.files, video];
    Object.defineProperty(data, "files", { value: files });
    return data;
  });
  for (const type of ["dragover", "drop"]) await page.locator(".file-list").dispatchEvent(type, { dataTransfer });
  await expect(toast(page, "video.mov is larger than 200 MB, so it was not added.")).toBeVisible();
  await expect(row(page, "small.txt")).toBeVisible();
});

test("a link is shown with an arrow, is not followed, and nothing on its menu changes it", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "a.txt": "a" });
  const { symlinkSync } = await import("node:fs");
  symlinkSync("a.txt", at("to-a"));
  await page.reload();
  await expect(row(page, "to-a")).toContainText("Link");
  await expect(row(page, "to-a").getByRole("button", { name: /^to-a/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for to-a", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["History"]);
});

test("what another page or the assistant changes shows in the open folder and in the open file", async ({ admin: page, server }) => {
  const { ada, id } = await shop(page, server, { "src/a.txt": "one", "b.txt": "b" });
  await row(page, "src").getByRole("button", { name: /^src/ }).click();
  await row(page, "a.txt").getByRole("button", { name: /^a\.txt/ }).click();
  const shown = page.getByRole("region", { name: "src/a.txt" }).locator("pre");
  await expect(shown).toHaveText("one");
  await ada.call("workspaces.saveFile", { id, path: "src/new.txt", text: "", base: null });
  await expect(row(page, "new.txt")).toBeVisible();
  const { hash } = await ada.call("workspaces.file", { id, path: "src/a.txt" });
  await ada.call("workspaces.saveFile", { id, path: "src/a.txt", text: "two", base: hash as string });
  await expect(shown).toHaveText("two");
  // Deleted elsewhere: it says so, and still leads to the history.
  await ada.call("workspaces.remove", { id, path: "src/a.txt" });
  await page.getByRole("region", { name: "src/a.txt" }).getByRole("button", { name: "History" }).click();
  await dialog(page).getByRole("listitem").first().getByRole("button", { name: "Undo" }).click();
  await expect(shown).toHaveText("two");
});

test("a file that is not UTF-8 is shown with the reason, and one that is no text only says so", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "a.txt": "a" });
  writeFileSync(at("latin.txt"), Buffer.from("caf\u00e9", "latin1"));
  writeFileSync(at("data.bin"), Buffer.from([0, 1, 2, 0, 255]));
  await page.reload();
  await row(page, "latin.txt").getByRole("button", { name: /^latin/ }).click();
  await expect(page.getByRole("region", { name: "latin.txt" }).locator("pre")).toHaveText("caf\u00e9");
  await expect(page.getByRole("region", { name: "latin.txt" })).toContainText("This file is not UTF-8 text. You can view and download it, not edit it.");
  await row(page, "data.bin").getByRole("button", { name: /^data/ }).click();
  await expect(page.getByRole("region", { name: "data.bin" })).toContainText("This file is not text. You can download it.");
});

test("a folder with very many files shows the first 10,000 and stays usable", async ({ admin: page, server }) => {
  const { at } = await shop(page, server, { "a.txt": "a" });
  mkdirSync(at("many"));
  for (let i = 0; i < 10_001; i++) writeFileSync(at(`many/f${String(i).padStart(5, "0")}.txt`), "");
  await page.reload();
  await row(page, "many").getByRole("button", { name: /^many/ }).click();
  // Asked in the page itself: while `expect` waits, it describes the whole page for its report, and with so many rows that takes minutes.
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>(".file-place .help")].some((note) => note.checkVisibility() && note.innerText === "Only the first 10,000 are shown."), undefined, { timeout: 5_000 });
  await expect(page.locator(".file-list li")).toHaveCount(10_000);
  // By its place, because looking for a name among so many takes the test itself too long.
  const latest = page.locator(".file-list li").last();
  await latest.scrollIntoViewIfNeeded();
  await latest.locator(".file-more").click();
  await latest.getByRole("menuitem", { name: "Rename" }).click();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("f09999.txt");
});

test("agent work shows the files of its workspace beside the conversation", async ({ admin: page, server }) => {
  const lines = Array.from({ length: 80 }, (_, index) => `const line${index + 1} = ${index + 1};`).join("\n");
  const { ada, id, at } = await shop(page, server, { "src/app.ts": lines, "src/components/button.ts": "", "README.md": "# Shop\n", "a-file-with-a-very-long-name-that-does-not-fit-beside-its-size-on-a-phone.txt": "a" });
  const { id: conversation } = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
  await page.goto(`http://localhost:${server.port}/#/c/${conversation}`);
  await expect(box(page)).toBeVisible();
  await page.getByRole("button", { name: "Workspace files" }).click();
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect(panel.getByRole("heading", { name: "Workspace files" })).toBeVisible();
  await look(page, "panel-top");
  await panel.getByRole("button", { name: /^src/ }).click();
  await panel.getByRole("button", { name: /^app\.ts/ }).click();
  await expect(panel.getByRole("region", { name: "src/app.ts" })).toBeInViewport();
  await look(page, "panel");
  await page.setViewportSize({ width: 390, height: 844 });
  await choose(page, "app.ts", "Delete");
  await expect(panel.locator(".toast")).toContainText("Deleted src/app.ts.");
  await expect(row(page, "app.ts")).toHaveCount(0);
  await panel.locator(".toast").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "app.ts")).toBeVisible();
  expect(readFileSync(at("src/app.ts"), "utf8")).toBe(lines);
  await wideLetters(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await fits(page);
});

test("the tree looks right on its own page", async ({ admin: page, server }) => {
  await shop(page, server, { "src/app.ts": "start();\n", "docs/a.md": "", "README.md": "# Shop\n", "package.json": "{}" });
  await row(page, "README.md").getByRole("button", { name: /^README/ }).click();
  await expect(page.getByRole("region", { name: "README.md" }).locator("pre")).toBeVisible();
  await page.locator(".files-head").scrollIntoViewIfNeeded();
  await look(page, "page");
  await page.getByRole("button", { name: "Actions for src", exact: true }).click();
  await look(page, "menu");
  await page.keyboard.press("Escape");
  await choose(page, "README.md", "Move");
  await look(page, "move");
});
