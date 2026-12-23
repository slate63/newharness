import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, send, test } from "./helpers.ts";
import { fits, last, setup, wideLetters } from "./making.ts";

const python = `# Adds up what was sold\nimport csv\n\n\ndef total(path, tax=0.19):\n    """Reads a table with <b>prices</b>."""\n    with open(path) as file:\n        return sum(float(row["price"]) for row in csv.DictReader(file)) * (1 + tax)\n`;
const site = `<!doctype html>\n<!-- A page of its own -->\n<h1 class="big">Sold</h1>\n<script>alert(1)</script>\n<p>5 &amp; 3</p>\n`;
const colours = "[class^=code-]";
const sourceOf = (page: Page) => page.locator(".item-source");
const step = (page: Page, name: string) => page.locator("details.tool").filter({ has: page.locator("summary", { hasText: name }) });

/** Pictures in light and dark, wide and on a phone, and once on a narrow one with the widest letters. What is shown has to fit. */
async function look(page: Page, name: string, shown: Locator): Promise<void> {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await shown.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await fits(page);
      await page.screenshot({ path: `test-results/file-colours-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test("a file of a workspace has the colours of its language, and one without a language has none", async ({ admin: page, server }) => {
  const { ada, services, space } = await setup(page, server);
  const { id } = await ada.call("workspaces.create", { kind: "scratch", name: "Shop" });
  const folder = services.workspaceManager.folder(space, id);
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src/sales.py"), python);
  writeFileSync(join(folder, "notes.txt"), "import this and return 42\n");
  await page.goto(`http://localhost:${server.port}/#/workspaces/${id}`);
  await page.getByRole("button", { name: /^notes\.txt/ }).click();
  const plain = page.getByRole("textbox", { name: "Text of notes.txt" });
  await expect(plain).toContainText("import this and return 42");

  await page.getByRole("button", { name: /^src/ }).click();
  await page.getByRole("button", { name: /^sales\.py/ }).click();
  const code = page.getByRole("textbox", { name: "Text of src/sales.py" });
  await expect(code.locator(".code-keyword").first()).toHaveText("import");
  await expect(code.locator(".code-comment")).toHaveText("# Adds up what was sold");
  expect((await code.locator(".cm-line").allTextContents()).join("\n")).toBe(python);
  await expect(code.locator("b")).toHaveCount(0);
  await look(page, "workspace", code);

  // The worker is there by now, so a language that somebody guessed would show.
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await page.getByRole("button", { name: /^notes\.txt/ }).click();
  await expect(plain).toBeVisible();
  await page.waitForTimeout(300);
  await expect(plain.locator(colours)).toHaveCount(0);
});

test("the request of a step is coloured once it is open, and its result stays plain", async ({ admin: page, server, script }) => {
  const { making, chat } = await setup(page, server);
  await chat();
  await making({ "sales.py": python }, "I made `sales.py`.");
  const reply = page.getByRole("article", { name: "Assistant" });
  await expect(reply.getByText("I made")).toBeVisible();

  script((request) => (last(request)?.role === "tool" ? { text: "Looked." } : { calls: [{ name: "find", args: { kind: "memory", query: "sales" } }, { name: "run", args: { command: "if true; then echo \"$HOME\"; fi # look" } }, { name: "read", args: { path: "/workspace/true 42.txt" } }] }));
  await send(page, "look");
  await expect(page.getByRole("article").getByText("Looked.", { exact: true })).toBeVisible();
  const find = step(page, "sales");
  await find.locator("summary").click();
  const [request, result] = [find.locator("pre").first(), find.locator("pre").last()];
  await expect(request.locator(".code-name")).toHaveText(['"kind"', '"query"']);
  await expect(request.locator(".code-string")).toHaveText(['"memory"', '"sales"']);
  expect(await request.textContent()).toBe(JSON.stringify({ kind: "memory", query: "sales" }, null, 2));
  await expect(result.locator(colours)).toHaveCount(0);

  const shell = step(page, "echo");
  await shell.locator("summary").click();
  await expect(shell.locator("pre").first().locator(".code-keyword")).toHaveText(["if", "then", "fi"]);
  await expect(shell.locator("pre").first().locator(".code-comment")).toHaveText("# look");
  await expect(shell.locator("pre").last().locator(colours)).toHaveCount(0);
  await look(page, "step", shell);

  // A request that is shown as its only words is no JSON.
  const read = step(page, "true 42.txt");
  await read.locator("summary").click();
  await expect(read.locator("pre").first()).toHaveText("/workspace/true 42.txt");
  await page.waitForTimeout(300);
  await expect(read.locator(colours)).toHaveCount(0);
  // A step that nobody opened asks for no colours.
  await expect(step(page, "make_report.py").locator("pre").first()).toHaveText("python3 make_report.py");
  await expect(step(page, "make_report.py").locator(colours)).toHaveCount(0);
});

test("the source of an item in the side panel is coloured, and stays text", async ({ admin: page, script }) => {
  const items = [
    { type: "html", title: "Shop", content: site }, { type: "svg", title: "Mark", content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9"/></svg>' },
    { type: "markdown", title: "Words", content: "# Sold\n\nSome **bold** text.\n" }, { type: "code", title: "Sales", language: "python", content: python }, { type: "diagram", title: "Way", content: "graph TD; Alpha-->Beta" },
  ];
  script((request) => (last(request)?.role === "tool" ? { text: "Here they are." } : { calls: items.map((item) => ({ name: "panel", args: { action: "create", ...item } })) }));
  await send(page, "make them");
  await expect(page.getByRole("article").getByText("Here they are.", { exact: true })).toBeVisible();
  const open = async (title: string): Promise<void> => {
    await page.getByRole("article", { name: "Assistant" }).getByRole("button", { name: new RegExp(title) }).click();
    await page.getByRole("button", { name: "Source" }).click();
    await expect(sourceOf(page)).toHaveText(items.find((item) => item.title === title)?.content ?? "");
  };
  await open("Shop");
  await expect(sourceOf(page).locator(".code-comment")).toHaveText("<!-- A page of its own -->");
  await expect(sourceOf(page).locator(".code-tag", { hasText: "h1" }).first()).toBeVisible();
  await expect(sourceOf(page).locator("h1, script")).toHaveCount(0);
  await look(page, "source", sourceOf(page));
  await open("Mark");
  await expect(sourceOf(page).locator(".code-tag", { hasText: "rect" })).toBeVisible();
  await expect(sourceOf(page).locator("svg")).toHaveCount(0);
  await open("Words");
  await expect(sourceOf(page).locator(".code-tag")).toHaveText("# Sold");
  await open("Sales");
  await expect(sourceOf(page).locator(".code-keyword").first()).toHaveText("import");
  await open("Way");
  await page.waitForTimeout(300);
  await expect(sourceOf(page).locator(colours)).toHaveCount(0);
});

test("a file that a step made is coloured in the side panel", async ({ admin: page, server }) => {
  const { chat, making } = await setup(page, server);
  await chat();
  await making({ "sales.py": python, "log.txt": "return 42\n" }, "I made `sales.py` and `log.txt`.");
  const open = (name: string) => page.getByRole("article", { name: "Assistant" }).getByRole("button", { name, exact: true }).click();
  await open("sales.py");
  await expect(sourceOf(page).locator(".code-keyword").first()).toHaveText("import");
  expect(await sourceOf(page).textContent()).toBe(python);
  await look(page, "made", sourceOf(page));
  await open("log.txt");
  await expect(sourceOf(page)).toHaveText("return 42\n");
  await page.waitForTimeout(300);
  await expect(sourceOf(page).locator(colours)).toHaveCount(0);
  await wideLetters(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await fits(page);
});
