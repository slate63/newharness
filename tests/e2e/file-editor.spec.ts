import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";
import { fits, wideLetters } from "./making.ts";

const dialog = (page: Page) => page.locator("dialog[open]").last();
const view = (page: Page, path: string) => page.getByRole("region", { name: path, exact: true });
const editor = (page: Page, path: string) => page.getByRole("textbox", { name: `Text of ${path}`, exact: true });
const mine = (page: Page) => page.getByRole("textbox", { name: "Your text", exact: true });
const theirs = (page: Page) => page.getByRole("textbox", { name: "In the file now", exact: true });
const saveButton = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const row = (page: Page, name: string) => page.locator(".file-list li").filter({ has: page.getByText(name, { exact: true }) });
const openRow = (page: Page, name: string) => row(page, name).locator("button.file-entry").click();
const asksToLeave = (page: Page) => expect(dialog(page)).toContainText("Leave without saving?");
const answer = async (page: Page, name: string) => { await dialog(page).getByRole("button", { name, exact: true }).click(); await expect(page.locator("dialog[open]")).toHaveCount(0); };
/** Puts the cursor at the end of the text and types. */
async function add(page: Page, field: ReturnType<typeof editor>, text: string): Promise<void> {
  await field.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

/** A workspace with these files, open on its own page. */
async function shop(page: Page, server: TestServer, files: Record<string, string | Buffer>) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  const { services } = server.core;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const { id } = await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const at = (path: string) => join(services.workspaceManager.folder(space, id), path);
  const read = (path: string) => readFileSync(at(path), "utf8");
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text); }
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await expect(page.getByRole("heading", { name: "Shop", level: 1 })).toBeVisible();
  return { ada, id, at, read, services, space };
}
/** Agent work in this workspace, with its files beside it. */
async function beside(page: Page, server: TestServer, ada: TestClient, workspaceId: string): Promise<string> {
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
  await ada.call("conversations.update", { id, mode: "accept-edits" });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(box(page)).toBeVisible();
  await page.getByRole("button", { name: "Workspace files" }).click();
  return id;
}
async function look(page: Page, name: string): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.locator(".file-view").scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await fits(page);
      await page.screenshot({ path: `test-results/file-editor-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("a file is changed and saved with the button and with the keyboard, and its line ends stay", async ({ admin: page, server }) => {
  const { read } = await shop(page, server, { "src/app.ts": "\uFEFFstart();\r\nstop();\r\n", "mixed.txt": "a\r\nb\r\nc\nd" });
  await openRow(page, "src");
  await openRow(page, "app.ts");
  const text = editor(page, "src/app.ts");
  await expect(text).toContainText("start();");
  await expect(saveButton(page)).toHaveAttribute("aria-disabled", "true");
  await add(page, text, "wait();");
  await expect(view(page, "src/app.ts").getByText("Edited", { exact: true })).toBeVisible();
  await saveButton(page).click();
  await expect(view(page, "src/app.ts").getByText("Edited", { exact: true })).toHaveCount(0);
  expect(read("src/app.ts")).toBe("\uFEFFstart();\r\nstop();\r\nwait();");
  await page.keyboard.press("Escape");
  await add(page, text, " // now");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => read("src/app.ts")).toBe("\uFEFFstart();\r\nstop();\r\nwait(); // now");
  await expect(view(page, "src/app.ts").getByText("Edited", { exact: true })).toHaveCount(0);

  // What was not saved can be taken back, and that as well.
  await add(page, text, "oops");
  await page.getByRole("button", { name: "Undo my changes" }).click();
  await expect(text).not.toContainText("oops");
  await page.locator(".toast").getByRole("button", { name: "Bring them back" }).click();
  await expect(text).toContainText("oops");
  await page.getByRole("button", { name: "Undo my changes" }).click();

  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await openRow(page, "mixed.txt");
  const notice = page.getByText("This file mixes two kinds of line ends. Saving makes them all alike.");
  await expect(notice).toBeVisible();
  await add(page, editor(page, "mixed.txt"), "!");
  await saveButton(page).click();
  await expect.poll(() => read("mixed.txt")).toBe("a\r\nb\r\nc\r\nd!");
  await expect(notice).toHaveCount(0);
});

test("when the assistant changes the file meanwhile, both texts are shown and neither is lost before the choice", async ({ admin: page, server, script }) => {
  const scripts: string[] = [];
  page.on("request", (request) => { if (request.resourceType() === "script") scripts.push(request.url()); });
  const { ada, id, read } = await shop(page, server, { "a.txt": "one\ntwo\nthree\nfour\n" });
  await beside(page, server, ada, id);
  await openRow(page, "a.txt");
  let content = "one\nTWO by the model\nthree\nfour\n";
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path: "/workspace/a.txt", content } }] }));
  await add(page, editor(page, "a.txt"), "mine");
  await send(page, "write it");
  await expect(page.getByRole("article").getByText("Written.")).toBeVisible();
  // Nothing happens to what is being written.
  await expect(editor(page, "a.txt")).toContainText("mine");
  expect(scripts.filter((url) => url.includes("/compare-"))).toEqual([]);
  await saveButton(page).click();
  await expect(page.getByText("The assistant changed this file while you were editing.")).toBeVisible();
  await expect(theirs(page)).toContainText("TWO by the model");
  await expect(mine(page)).toContainText("mine");
  await expect(mine(page)).toContainText("two");
  expect(scripts.filter((url) => url.includes("/compare-"))).toHaveLength(1);
  expect(read("a.txt")).toBe(content);
  await look(page, "conflict");
  // Joined by hand, and then kept.
  await add(page, mine(page), " joined");
  await page.keyboard.press("ControlOrMeta+s");
  expect(read("a.txt")).toBe(content);
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => read("a.txt")).toBe("one\ntwo\nthree\nfour\nmine joined");
  await expect(editor(page, "a.txt")).toContainText("mine joined");

  // The assistant reads what the person saved, and writes again while they go on.
  content = "all new\n";
  script((request) => {
    const answers = request.messages.slice(request.messages.findLastIndex(({ role }) => role === "user")).filter(({ role }) => role === "tool").length;
    return [{ calls: [{ name: "read", args: { path: "/workspace/a.txt" } }] }, { calls: [{ name: "write", args: { path: "/workspace/a.txt", content } }] }][answers] ?? { text: "Written anew." };
  });
  await add(page, editor(page, "a.txt"), " again");
  await send(page, "write it anew");
  await expect(page.getByRole("article").getByText("Written anew.")).toBeVisible();
  await saveButton(page).click();
  await expect(theirs(page)).toContainText("all new");
  await page.getByRole("button", { name: "Take theirs" }).click();
  await expect(editor(page, "a.txt")).toHaveText("all new");
  expect(read("a.txt")).toBe(content);
});

test("single places are taken over side by side, and on a phone the texts stand below each other", async ({ admin: page, server }) => {
  const many = Array.from({ length: 60 }, (_unused, index) => `line ${index + 1}`);
  const { at, read } = await shop(page, server, { "a.txt": many.join("\n") });
  await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  const other = many.with(0, "first of theirs").with(40, "second of theirs").join("\n");
  writeFileSync(at("a.txt"), other);
  await saveButton(page).click();
  // Nobody said who it was.
  await expect(page.getByText("This file was changed while you were editing.")).toBeVisible();
  const [left, right] = [await theirs(page).boundingBox(), await mine(page).boundingBox()];
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
  await page.locator(".file-view").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/file-editor-side-by-side-light.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(250);
  await page.screenshot({ path: "test-results/file-editor-side-by-side-dark.png" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "Use these lines" }).first().focus();
  await page.keyboard.press("Enter");
  await expect(mine(page)).toContainText("first of theirs");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Use these lines" })).toHaveCount(0);
  await expect.poll(async () => {
    const [upper, lower] = [await theirs(page).boundingBox(), await mine(page).boundingBox()];
    return upper !== null && lower !== null && upper.x === lower.x && upper.y + upper.height <= lower.y + lower.height;
  }).toBe(true);
  await expect(mine(page)).toContainText("first of theirs");
  await page.getByRole("button", { name: "Next difference" }).click();
  await expect(theirs(page).getByText("second of theirs")).toBeInViewport();
  await expect(mine(page).getByText("line 41", { exact: true })).toBeInViewport();
  await look(page, "conflict-long");
  await wideLetters(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await fits(page);
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => read("a.txt")).toBe(`${many.with(0, "first of theirs").join("\n")} mine`);
});

test("leaving a file, the panel or the page asks while something is not saved", async ({ admin: page, server }) => {
  const { ada, id, read } = await shop(page, server, { "a.txt": "a", "b.txt": "b" });
  // Without a change nothing asks.
  await openRow(page, "a.txt");
  await expect(editor(page, "a.txt")).toBeVisible();
  await openRow(page, "b.txt");
  await add(page, editor(page, "b.txt"), " mine");
  await openRow(page, "a.txt");
  await asksToLeave(page);
  await look(page, "leave");
  await answer(page, "Stay");
  await expect(editor(page, "b.txt")).toContainText("b mine");
  await view(page, "b.txt").getByRole("button", { name: "Close the file" }).click();
  await asksToLeave(page);
  await answer(page, "Stay");

  const address = page.url();
  await page.goBack();
  await asksToLeave(page);
  expect(page.url()).toBe(address);
  await answer(page, "Stay");
  await page.getByRole("link", { name: "New agent work here" }).click();
  await asksToLeave(page);
  expect(page.url()).toBe(address);
  await answer(page, "Stay");
  await expect(editor(page, "b.txt")).toContainText("b mine");
  const [closing] = await Promise.all([page.waitForEvent("dialog"), page.evaluate("void setTimeout(() => location.reload())")]);
  expect(closing.type()).toBe("beforeunload");
  await closing.dismiss();
  await expect(editor(page, "b.txt")).toContainText("b mine");
  await page.getByRole("link", { name: "New agent work here" }).click();
  await answer(page, "Leave");
  await expect(page).toHaveURL(/#\/agent\//);
  expect(read("b.txt")).toBe("b");

  await beside(page, server, ada, id);
  const panel = page.getByRole("complementary", { name: "Side panel" });
  if ((await editor(page, "a.txt").count()) === 0) await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  await panel.getByRole("button", { name: "Close the side panel" }).click();
  await asksToLeave(page);
  await answer(page, "Stay");
  await page.getByRole("button", { name: "Performance", exact: true }).click();
  await asksToLeave(page);
  await answer(page, "Stay");
  await expect(editor(page, "a.txt")).toContainText("a mine");
  // On a phone Back closes the panel.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate("history.state?.layers ?? 0")).toBe(1);
  await page.goBack();
  await asksToLeave(page);
  await answer(page, "Stay");
  await expect(editor(page, "a.txt")).toContainText("a mine");
  await panel.getByRole("button", { name: "Close the side panel" }).click();
  await answer(page, "Leave");
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Workspace files" }).click();
  await expect(editor(page, "a.txt")).toHaveText("a");
});

test("a file that acts later asks once for each opening, and while a command runs nothing is asked or lost", async ({ admin: page, server }) => {
  const { read, services } = await shop(page, server, { ".mcp.json": "{}", "b.txt": "b" });
  const sentence = "This file can make programs run or change what the assistant is told.";
  await openRow(page, ".mcp.json");
  const text = editor(page, ".mcp.json");
  services.workspaceManager.commandRuns = () => true;
  await add(page, text, " ");
  await saveButton(page).click();
  await expect(view(page, ".mcp.json")).toContainText("A command is still running here. Stop it first.");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await look(page, "running");
  services.workspaceManager.commandRuns = () => false;
  await saveButton(page).click();
  await expect(dialog(page)).toContainText(sentence);
  await answer(page, "Cancel");
  expect(read(".mcp.json")).toBe("{}");
  await saveButton(page).click();
  await answer(page, "Save");
  await expect.poll(() => read(".mcp.json")).toBe("{} ");
  await add(page, text, " ");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => read(".mcp.json")).toBe("{}  ");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await openRow(page, "b.txt");
  await expect(editor(page, "b.txt")).toBeVisible();
  await openRow(page, ".mcp.json");
  await add(page, text, " ");
  await saveButton(page).click();
  await expect(dialog(page)).toContainText(sentence);
});

test("a file that is not UTF-8 is only shown", async ({ admin: page, server }) => {
  await shop(page, server, { "latin.txt": Buffer.from("caf\u00e9", "latin1") });
  await openRow(page, "latin.txt");
  await expect(view(page, "latin.txt")).toContainText("caf\u00e9");
  await expect(view(page, "latin.txt")).toContainText("This file is not UTF-8 text. You can view and download it, not edit it.");
  await expect(saveButton(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /^Text of/ })).toHaveCount(0);
});

test("a file that was deleted or renamed meanwhile keeps the text, and can be saved again", async ({ admin: page, server }) => {
  const { at, read } = await shop(page, server, { "a.txt": "a\r\nb", "b.txt": "b" });
  await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  await page.getByRole("button", { name: "Actions for a.txt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("c.txt");
  await dialog(page).getByRole("button", { name: "Rename" }).click();
  await expect(editor(page, "c.txt")).toContainText("b mine");
  await saveButton(page).click();
  await expect.poll(() => read("c.txt")).toBe("a\r\nb mine");

  await add(page, editor(page, "c.txt"), " more");
  await page.getByRole("button", { name: "Actions for c.txt", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText("This file was deleted while you were editing.")).toBeVisible();
  await look(page, "deleted");
  await page.getByRole("button", { name: "Save it again" }).click();
  await expect.poll(() => existsSync(at("c.txt")) && read("c.txt")).toBe("a\r\nb mine more");
  await expect(page.getByText("This file was deleted while you were editing.")).toHaveCount(0);

  const close = view(page, "c.txt").locator(".notice").getByRole("button", { name: "Close", exact: true });
  // The page may notice by itself first. Saving then means to save it again, which brings the file back: then there is nothing left to save, and it starts anew.
  await expect(async () => {
    if (!(await close.isVisible())) {
      await add(page, editor(page, "c.txt"), "!");
      rmSync(at("c.txt"), { force: true });
      await editor(page, "c.txt").press("ControlOrMeta+s");
    }
    await close.click({ timeout: 2000 });
  }).toPass();
  await expect(view(page, "c.txt")).toHaveCount(0);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await openRow(page, "b.txt");
  await expect(editor(page, "b.txt")).toHaveText("b");
});

test("without a connection the text stays, and is saved when it is back", async ({ admin: page, server }) => {
  const open = new Set<{ close: () => unknown }>();
  let isCut = false;
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    if (isCut) return void socket.close();
    open.add(socket);
    socket.connectToServer();
  });
  await page.reload();
  const { read } = await shop(page, server, { "a.txt": "a" });
  await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  isCut = true;
  for (const socket of open) void socket.close();
  await expect(saveButton(page)).toHaveAttribute("aria-disabled", "true");
  await editor(page, "a.txt").press("ControlOrMeta+s");
  await expect(view(page, "a.txt")).toContainText("Not saved: no connection. Your text stays here.");
  isCut = false;
  await expect(saveButton(page)).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
  await saveButton(page).click();
  await expect.poll(() => read("a.txt")).toBe("a mine");
  await expect(view(page, "a.txt")).not.toContainText("Not saved");
});

test("without the editor a plain text field does the same", async ({ admin: page, server }) => {
  await page.route(/\/assets\/(editor|compare)-[^/]*\.js/, (route) => route.abort());
  await page.reload();
  const { at, read } = await shop(page, server, { "a.txt": "one\ntwo" });
  await openRow(page, "a.txt");
  const field = page.locator("textarea.text-editor-plain");
  await field.fill("one\nmine");
  await field.press("ControlOrMeta+s");
  await expect.poll(() => read("a.txt")).toBe("one\nmine");
  await field.fill("one\nmine again");
  writeFileSync(at("a.txt"), "one\ntheirs");
  await saveButton(page).click();
  await expect(theirs(page)).toHaveValue("one\ntheirs");
  await expect(theirs(page)).toHaveAttribute("readonly", "");
  await mine(page).fill("one\nboth");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => read("a.txt")).toBe("one\nboth");
  await expect(field).toHaveValue("one\nboth");
});

test("signing out asks, and a session that ends by itself keeps the text for the same person", async ({ admin: page, server }) => {
  const { ada, id } = await shop(page, server, { "a.txt": "a" });
  await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(dialog(page)).toContainText("This is not saved and is deleted when you sign out: “a.txt”.");
  await answer(page, "Cancel");
  const sessions = await ada.call("account.sessions", {});
  for (const session of sessions) if (!session.current) await ada.confirmed("account.revokeSession", { id: session.id });
  await expect(page.getByLabel(/^username/i)).toBeVisible();
  await expect(page.getByText("a mine")).toHaveCount(0);
  await page.getByLabel(/^username/i).fill("ada");
  await page.locator("input[type=password]").fill(password);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(id));
  await expect(editor(page, "a.txt")).toContainText("a mine");
});

test("a file that a helper works on asks at each save", async ({ admin: page, server }) => {
  const { id, read, services, space } = await shop(page, server, { "a.txt": "a" });
  const { all } = space.conversations;
  const helper = { id: "helper", workspaceId: id, helper: { kind: "builder", files: ["a.txt"] } };
  space.conversations.all = () => [...all.call(space.conversations), helper as never];
  const { isRunning } = services.engine;
  services.engine.isRunning = (each) => each === "helper" || isRunning.call(services.engine, each);
  await openRow(page, "a.txt");
  for (const text of ["a1", "a12"]) {
    await add(page, editor(page, "a.txt"), text.at(-1)!);
    await saveButton(page).click();
    await expect(dialog(page)).toContainText("A helper is working on this file. Save anyway?");
    await answer(page, "Save");
    await expect.poll(() => read("a.txt")).toBe(text);
  }
  space.conversations.all = all;
  services.engine.isRunning = isRunning;
});

test("what the assistant makes in the side panel does not take the place of a file that is not saved", async ({ admin: page, server, script }) => {
  const { ada, id } = await shop(page, server, { "a.txt": "a" });
  await beside(page, server, ada, id);
  await openRow(page, "a.txt");
  await add(page, editor(page, "a.txt"), " mine");
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Plan", content: "# Plan" } }] }));
  await send(page, "make a plan");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Side panel: 1 item" })).toBeVisible();
  await expect(editor(page, "a.txt")).toContainText("a mine");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});
