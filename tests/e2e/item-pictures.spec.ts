import { readFile, writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import type { Script } from "../fixtures/fake-model.ts";
import { expect, password, send, test } from "./helpers.ts";

const fence = "```";
const chart = "flowchart LR\n  A[Collect receipts] --> B{Complete?}\n  B -->|yes| C[Send to accounting]\n  B -->|no| A";
type Item = { type: string; content: string; title?: string };
async function show(page: Page, script: (script: Script) => void, item: Item): Promise<void> {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : { calls: [{ name: "panel", args: { action: "create", title: "Plän A/B", ...item } }] }));
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.").last()).toBeVisible();
  // In a new chat the item can arrive before the chat itself is open, and then it waits in its card.
  await page.getByRole("article").getByRole("button", { name: /^(Plän A\/B|Costs) / }).last().click();
  await expect(button(page)).toBeVisible();
}
const button = (page: Page) => page.getByRole("button", { name: "Download", exact: true });
async function save(page: Page, name: string): Promise<{ name: string; bytes: Buffer }> {
  const waiting = page.waitForEvent("download");
  await button(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  const file = await waiting;
  // One browser gives a letter and its two dots as two characters.
  return { name: file.suggestedFilename().normalize(), bytes: await readFile(await file.path()) };
}
/** What a picture looks like in a page of its own. */
async function look(page: Page, png: Buffer) {
  const other = await page.context().newPage();
  const seen = await other.evaluate(async (address) => {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = address; });
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0, clear = 0;
    for (let at = 0; at < data.length; at += 4) { if (Number(data[at]) < 100) dark++; if (Number(data[at + 3]) < 255) clear++; }
    return { width: canvas.width, height: canvas.height, corner: [...data.slice(0, 4)], dark, clear };
  }, `data:image/png;base64,${png.toString("base64")}`);
  await other.close();
  return seen;
}
const keep = async (name: string, bytes: Buffer) => { if (process.env.NH_SCREENSHOTS) await writeFile(`test-results/${name}`, bytes); };

test("a diagram is saved as a picture on white and as a drawing, also in the dark", async ({ admin: page, script, browserName }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await show(page, script, { type: "diagram", content: chart });
  const png = await save(page, "PNG");
  await keep(`diagram-${browserName}.png`, png.bytes);
  expect(png.name).toBe("Plän AB.png");
  const seen = await look(page, png.bytes);
  expect(seen.width).toBeGreaterThanOrEqual(200);
  expect(seen).toMatchObject({ corner: [255, 255, 255, 255], clear: 0 });
  // Letters and lines are on it.
  expect(seen.dark).toBeGreaterThan(1500);
  const svg = await save(page, "SVG");
  const text = svg.bytes.toString("utf8");
  await keep(`diagram-${browserName}.svg`, svg.bytes);
  expect(svg.name).toBe("Plän AB.svg");
  expect(text).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  expect(text).not.toMatch(/foreignObject|<script/i);
  expect(text.split(/<[^>]*>/).join("")).toMatch(/Collect\s*receipts/);
  // Nothing of it is left in the page, and the menu can be used again.
  await expect(page.locator(".making-frame")).toHaveCount(0);
  await expect(button(page)).not.toHaveAttribute("aria-disabled");
});

test("a drawing is saved as a picture in twice its size, and at most 4,000 points wide", async ({ admin: page, script }) => {
  const drawing = (size: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${size}><script>parent.taken = 1</script><image href="https://elsewhere.example/a.png" width="9" height="9"/><rect width="100%" height="50%" fill="#123456"/></svg>`;
  await show(page, script, { type: "svg", content: drawing('viewBox="0 0 300 100"') });
  await button(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["SVG", "PNG"]);
  await button(page).click();
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  const small = await look(page, (await save(page, "PNG")).bytes);
  expect(small).toMatchObject({ width: 600, height: 200, dark: 600 * 100, clear: 0 });
  await show(page, script, { type: "svg", content: drawing('width="5000" height="1000"') });
  await expect(page.frameLocator(".item-frame").locator('svg[width="5000"]')).toBeAttached();
  expect(await look(page, (await save(page, "PNG")).bytes)).toMatchObject({ width: 4000, height: 800 });
});

test("the web page of a document is one file with its formulas and diagrams, and loads and runs nothing", async ({ admin: page, script, browserName }) => {
  const content = [
    "# Costs", "Text with $x^2$ and [a link](https://example.com/a).", "$$\\int_0^1 x\\,dx$$", "![A photo](https://elsewhere.example/p.png)",
    "| Month | Sum |\n|---|--:|\n| May | 3 |", `${fence}python\nimport csv\n${fence}`, `${fence}mermaid\n${chart}\n${fence}`, `${fence}mermaid\nno diagram at all\n${fence}`,
    '<img src=x onerror="document.title=1"><script>document.title = 2</script><b>bold</b>',
  ].join("\n\n");
  await show(page, script, { type: "markdown", content, title: "Costs </title><script>1</script>" });
  const file = await save(page, "Web page");
  const text = file.bytes.toString("utf8");
  await keep(`page-${browserName}.html`, file.bytes);
  expect(file.name).toBe("Costs titlescript1script.html");
  expect(text).toMatch(/^<!doctype html>/);
  expect(text.match(/<math/g)).toHaveLength(2);
  expect(text.split(/<title>.*?<\/title>/).join("")).not.toMatch(/<script|<img|<link|onerror|@import|url\((?!["']?#)/i);
  // Addresses stand only in links.
  expect(text.split(/<a [^>]*>/).join("")).not.toMatch(/https?:/);

  const other = await page.context().newPage();
  const asked: string[] = [];
  other.on("request", (request) => { if (request.url() !== "https://saved.example/") asked.push(request.url()); });
  await other.route("https://saved.example/", (route) => route.fulfill({ contentType: "text/html", body: file.bytes }));
  await other.goto("https://saved.example/");
  await expect(other).toHaveTitle("Costs </title><script>1</script>");
  await expect(other.getByRole("heading", { name: "Costs" })).toBeVisible();
  await expect(other.locator("math").first()).toBeVisible();
  await expect(other.locator(".katex, .katex-html")).toHaveCount(0);
  await expect(other.locator(".diagram svg")).toHaveCount(1);
  await expect(other.getByText("no diagram at all")).toBeVisible();
  await expect(other.locator(".code-keyword")).toHaveText("import");
  expect(await other.locator(".code-keyword").evaluate((each) => getComputedStyle(each).color)).toBe("rgb(118, 62, 189)");
  for (const width of [1280, 390]) {
    await other.setViewportSize({ width, height: 900 });
    expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.NH_SCREENSHOTS) await other.screenshot({ path: `test-results/page-${browserName}-${width}.png`, fullPage: true });
  }
  // Its own rules stop a script, should one ever get into it.
  await other.evaluate(() => { const element = document.createElement("script"); element.textContent = "document.title = 'ran'"; document.body.append(element); });
  await expect(other).toHaveTitle(/^Costs/);
  expect(asked).toEqual([]);
  await other.close();
});

/** Pretends that the server can make Word and PowerPoint files, so that this says nothing about them. What is saved is Markdown. */
async function pretendExports(page: Page): Promise<{ pictures?: string[] }[]> {
  const asked: { pictures?: string[] }[] = [];
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    const core = socket.connectToServer();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message)) as { method: string; params: { pictures?: string[] } };
      if (request.method !== "panel.export") return core.send(message);
      asked.push(request.params);
      core.send(JSON.stringify({ ...request, params: { ...request.params, format: "md" } }));
    });
    core.onMessage((message) => {
      const reply = JSON.parse(String(message)) as { result?: { exports?: string[] } };
      if (reply.result?.exports) reply.result.exports = ["md", "docx", "pptx"];
      socket.send(JSON.stringify(reply));
    });
  });
  await page.reload();
  return asked;
}
const mermaid = (source: string) => `${fence}mermaid\n${source}\n${fence}`;
const wide = mermaid("flowchart LR\n  A[One] --> B[Two] --> C[Three] --> D[Four] --> E[Five]"), high = mermaid("flowchart TB\n  A[One] --> B[Two] --> C[Three] --> D[Four] --> E[Five]");
const shapes = async (page: Page, sent: string[] | undefined) => {
  const found: string[] = [];
  for (const text of sent ?? []) { if (text === "") { found.push("none"); continue; } const { width, height } = await look(page, Buffer.from(text, "base64")); found.push(width > height ? "wide" : "high"); }
  return found;
};

test("a Word file gets the diagrams of its document as pictures, in their order, with what was just typed", async ({ admin: page, script }) => {
  const asked = await pretendExports(page);
  await show(page, script, { type: "markdown", content: `${wide}\n\n${mermaid("no diagram at all")}\n\nLast.` });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: /^Text of/ }).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(`\n\n${high}\n`);
  await save(page, "Word");
  expect(asked).toHaveLength(1);
  expect(await shapes(page, asked[0]?.pictures)).toEqual(["wide", "none", "high"]);
});

test("a PowerPoint file gets the diagrams on its slides, and not those in the notes", async ({ admin: page, server }) => {
  const asked = await pretendExports(page);
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password });
  await client.connect();
  const { id } = await client.call("conversations.create", { kind: "chat" });
  const { accounts, spaces, panel } = server.core.services;
  panel.create(spaces.get(accounts.users()[0]!.id), id, { type: "slides", title: "Talk", content: `# One\n\n${high}\n\nNotes:\n\n${high}\n\n---\n\n# Two\n\n${wide}\n`, language: "" });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();
  await save(page, "PowerPoint");
  expect(asked).toHaveLength(1);
  expect(await shapes(page, asked[0]?.pictures)).toEqual(["high", "wide"]);
});

test("what cannot be drawn is not saved, and the page says so", async ({ admin: page, script }) => {
  await show(page, script, { type: "diagram", content: "no diagram at all" });
  await button(page).click();
  await page.getByRole("menuitem", { name: "PNG", exact: true }).click();
  await expect(page.getByText("This could not be made. Choose another kind of file.", { exact: true })).toBeVisible();
  await expect(page.locator(".making-frame")).toHaveCount(0);
  await expect(button(page)).not.toHaveAttribute("aria-disabled");
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await button(page).click();
    await expect(page.getByRole("menuitem")).toHaveText(["SVG", "PNG", "Source"]);
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/not-made-${width}-${colorScheme}.png`, animations: "disabled" });
    await button(page).click();
    await expect(page.getByRole("menuitem")).toHaveCount(0);
  }
});
