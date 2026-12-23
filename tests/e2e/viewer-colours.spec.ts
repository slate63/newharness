import type { Page, Request } from "@playwright/test";
import type { Script } from "../fixtures/fake-model.ts";
import { expect, send, test } from "./helpers.ts";
import { last } from "./making.ts";

const fence = "```";
const python = `# Adds up what was sold\nimport csv\n\n\ndef total(path, tax=0.19):\n    """Reads a table\n    with <b>prices</b>,\n\n    one in each row."""\n    with open(path) as file:\n        return sum(float(row["price"]) for row in csv.DictReader(file)) * (1 + tax)\n`;
const frame = (page: Page) => page.frameLocator("iframe");
const lines = (page: Page) => frame(page).locator(".line");
const colours = "[class^=code-]";
type Item = { type: string; content: string; language?: string };
async function show(page: Page, script: (script: Script) => void, item: Item): Promise<void> {
  script((request) => (last(request)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", title: "Item", ...item } }] }));
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
}

test("code in the side panel has the colours of its language, line by line, and the frame fetches nothing but its own files", async ({ admin: page, server, script }) => {
  const asked: Request[] = [];
  page.on("request", (request) => { if (request.frame() !== page.mainFrame()) asked.push(request); });
  await show(page, script, { type: "code", language: "python", content: python });
  await expect(lines(page).nth(1).locator(".code-keyword")).toHaveText("import");
  await expect(lines(page).nth(0).locator(".code-comment")).toHaveText("# Adds up what was sold");
  // A text over four lines, one of them empty, has its colour in each and keeps the lines apart.
  await expect(frame(page).locator(".code-string")).toHaveText(['"""Reads a table', "    with <b>prices</b>,", '    one in each row."""', '"price"']);
  expect(await lines(page).allTextContents()).toEqual(python.trimEnd().split("\n").map((line) => `${line}\n`));
  await expect(frame(page).locator("b")).toHaveCount(0);
  expect(await lines(page).last().evaluate((line) => { const { counterIncrement, display } = getComputedStyle(line); return [counterIncrement, display, getComputedStyle(line, "::before").content]; })).toEqual(["line 1", "block", "counter(line)"]);

  const own = `http://localhost:${server.port}/`;
  const paths = asked.map((request) => request.url());
  expect(paths.filter((address) => address.startsWith(`${own}panel-lib/`)).length).toBeGreaterThan(1);
  expect(paths.filter((address) => !address.startsWith(`${own}panel-lib/`) && !address.startsWith(`${own}panel/`))).toEqual([]);

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(lines(page).nth(1).locator(".code-keyword")).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/viewer-colours-${width}-${colorScheme}.png` });
    }
  }
});

test("a long text is shown whole and stays plain behind its first 50,000 characters", async ({ admin: page, script }) => {
  const line = "const a = 1;";
  const content = Array.from({ length: 4000 }, () => line).join("\n");
  await show(page, script, { type: "code", language: "ts", content });
  await expect(lines(page)).toHaveCount(4000);
  await expect(lines(page).first().locator(".code-keyword")).toHaveText("const");
  // Each line is 13 characters long with its end, so the limit is inside the line with the number 3847.
  await expect(lines(page).nth(3845).locator(".code-number")).toHaveText("1");
  expect(await lines(page).nth(3846).textContent()).toBe(`${line}\n`);
  await expect(lines(page).nth(3847).locator(colours)).toHaveCount(0);
  await expect(lines(page).last().locator(colours)).toHaveCount(0);
  await expect(lines(page).last()).toHaveText(line);
});

test("a hostile text does not hold up the frame", async ({ admin: page, script, browserName }) => {
  test.skip(browserName !== "chromium", "only this browser tells how long the page was busy");
  await page.addInitScript(() => {
    Object.assign(window, { longest: 0 });
    new PerformanceObserver((list) => { for (const { duration } of list.getEntries()) Object.assign(window, { longest: Math.max((window as unknown as { longest: number }).longest, duration) }); }).observe({ type: "longtask", buffered: true });
  });
  await page.reload();
  await show(page, script, { type: "code", language: "java", content: `int a = 1;\n${"x".repeat(49_980)}` });
  await expect(lines(page).first().locator(".code-number")).toHaveText("1");
  await expect(lines(page)).toHaveCount(2);
  expect(await lines(page).last().textContent()).toHaveLength(49_981);
  await page.waitForTimeout(500);
  const longest = await lines(page).last().evaluate(() => (window as unknown as { longest: number }).longest);
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThan(1000);
});

test("code in a document has colours, also inside a list, and all of it shares one limit", async ({ admin: page, script }) => {
  const long = Array.from({ length: 3900 }, () => "const b = 2;").join("\n");
  await show(page, script, { type: "markdown", content: `# Sold\n\n${fence}python\n${python}${fence}\n\n- One\n\n  ${fence}ts\n  const c = 3;\n  ${fence}\n\n${fence}nolanguage\nconst d = 4;\n${fence}\n\n${fence}ts\n${long}\n${fence}\n\n${fence}ts\nconst last = 5;\n${fence}\n` });
  const blocks = frame(page).locator("figure.code code");
  await expect(blocks.first().locator(".code-keyword").first()).toHaveText("import");
  expect(await blocks.first().textContent()).toBe(python.trimEnd());
  await expect(frame(page).locator("li .code-keyword")).toHaveText("const");
  expect(await frame(page).locator("li code").textContent()).toBe("const c = 3;\n");
  await expect(blocks.nth(1).locator("span")).toHaveCount(0);
  await expect(blocks.nth(2).locator(".code-number").first()).toHaveText("2");
  expect(await blocks.nth(2).textContent()).toBe(long);
  await expect(blocks.nth(3)).toHaveText("const last = 5;");
  await expect(blocks.nth(3).locator("span")).toHaveCount(0);
});
