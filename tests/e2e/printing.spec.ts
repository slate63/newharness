import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Page } from "@playwright/test";
import { readFile } from "../../packages/core/src/knowledge/read-file.ts";
import type { PanelType } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";
import { expect, test } from "./helpers.ts";

const sentence = "The council pays for the quay, and the harbour pays for the cranes, the lamps and the ropes. ";
const plan = `# The new harbour

${Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1}. ${sentence.repeat(3)}`).join("\n\n")}

## What it costs

$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$

\`\`\`mermaid
flowchart TD
  A[Quay] --> B[Cranes]
  B --> C[Ships]
\`\`\`

\`\`\`ts
const cost = ${Array.from({ length: 30 }, (_, index) => `part${index}`).join(" + ")} + lastPart;
\`\`\`

| Year | ${Array.from({ length: 14 }, (_, index) => `Reserved${index}`).join(" | ")} | LastColumn |
|${"---|".repeat(16)}
${Array.from({ length: 60 }, (_, index) => `| ${2027 + index} |${" 12345 |".repeat(14)} end${index} |`).join("\n")}

<details><summary>More</summary><p>Folded away.</p></details>

[the plan](https://harbour.example/plan)`;

type Printed = { diagrams: number; formulas: number; waiting: number; letters: number; theme: string | undefined };
const panel = (page: Page) => page.getByRole("complementary", { name: "Side panel" });
const link = (page: Page) => page.getByRole("menuitem", { name: /^PDF/ });
const picture = async (page: Page, name: string) => { if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/printing/${name}.png`, animations: "disabled" }); };
const printed = (tab: Page) => tab.evaluate("window.printed") as Promise<Printed[]>;

/** Puts an item into a new chat, opens it beside the chat and prints it from the menu "Download". */
async function print(page: Page, server: TestServer, type: PanelType, content: string) {
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const { id: conversationId } = await client.call("conversations.create", { kind: "chat" });
  const { accounts, spaces, panel: items } = server.core.services;
  items.create(spaces.get(accounts.users()[0]!.id), conversationId, { type, title: "Plan", content, language: "" });
  // Notes what is there at the moment of printing. No window opens in a test.
  await page.context().addInitScript(`window.printed = []; window.print = () => {
    const fonts = [...document.fonts];
    window.printed.push({ diagrams: document.querySelectorAll(".diagram svg").length, formulas: document.querySelectorAll(".katex").length,
      waiting: fonts.filter(({ status }) => status === "loading").length, letters: fonts.filter(({ status }) => status === "loaded").length, theme: document.documentElement.dataset.theme });
  };`);
  await page.goto(`http://localhost:${server.port}/#/c/${conversationId}`);
  await page.getByRole("button", { name: "Side panel: 1 item", expanded: false }).click();
  await panel(page).getByRole("button", { name: "Download", exact: true }).click();
  await expect(link(page)).toHaveAttribute("href", /\/panel\//);
  await expect(link(page)).toHaveAttribute("rel", "noopener noreferrer");
  await picture(page, `menu-${type}`);
  const address = await link(page).getAttribute("href");
  const problems: string[] = [];
  page.context().once("page", (tab) => {
    tab.on("pageerror", (error) => problems.push(error.message));
    tab.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) problems.push(message.text()); });
    tab.on("dialog", (dialog) => { problems.push(dialog.message()); void dialog.dismiss(); });
    tab.on("request", (request) => { if (!/^(data|blob):/.test(request.url()) && !request.url().startsWith(`http://localhost:${server.port}/panel`)) problems.push(request.url()); });
  });
  const opened = page.context().waitForEvent("page");
  await link(page).click();
  const tab = await opened;
  await expect.poll(() => printed(tab)).toHaveLength(1);
  return { tab, problems, address };
}
/** What the browser puts into a PDF, with the size of its pages in points. */
async function pdfOf(tab: Page, name: string): Promise<{ text: string; pages: [number, number][] }> {
  const bytes = await tab.pdf({ preferCSSPageSize: true });
  if (process.env.NH_SCREENSHOTS) { mkdirSync("test-results/printing", { recursive: true }); writeFileSync(`test-results/printing/${name}.pdf`, bytes); }
  const read = await readFile(bytes, `${name}.pdf`);
  const boxes = [...bytes.toString("latin1").matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
  return { text: "text" in read ? read.text.replace(/\s+/g, " ") : "", pages: boxes.map(([, width, height]) => [Math.round(Number(width)), Math.round(Number(height))]) };
}

test("a document is printed once, when its drawings are there, and all of it is in the PDF as text", async ({ admin: page, server, browserName }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const { tab, problems } = await print(page, server, "markdown", plan);
  const [first] = await printed(tab);
  expect(first).toMatchObject({ diagrams: 1, formulas: 1, waiting: 0, theme: "light" });
  expect(first!.letters).toBeGreaterThan(0);
  expect(await tab.evaluate("[window.origin, String(window.opener), document.title]")).toEqual(["null", "null", "Plan"]);
  await expect(tab.getByText("If nothing happens, press Print, or use Share and then Print.")).toBeVisible();
  await expect(tab.getByText("Folded away.")).toBeVisible();
  for (const width of [1280, 390]) {
    await tab.setViewportSize({ width, height: 800 });
    await expect(tab.getByRole("button", { name: "Print" })).toBeInViewport({ ratio: 1 });
    await picture(tab, `document-${width}`);
  }
  await tab.getByText("the plan").click();
  await tab.getByRole("button", { name: "Print" }).click();
  expect(await printed(tab)).toHaveLength(2);
  if (browserName === "chromium") {
    const { text, pages } = await pdfOf(tab, "document");
    for (const part of ["The new harbour", "Paragraph 40.", "Quay", "lastPart", "Folded away.", "end0", "end59"]) expect(text).toContain(part);
    // The table is longer than a page, and each page of it says what its columns are.
    expect(text.match(/LastColumn/g)!.length).toBeGreaterThan(1);
    expect(text).not.toContain("If nothing happens");
    expect(text).toContain(`${pages.length} / ${pages.length}`);
    expect(new Set(pages.map(String))).toEqual(new Set(["612,792"]));
  }
  expect(problems).toEqual([]);
  expect(page.context().pages()).toHaveLength(2);
});

test("each slide is a page without its notes, and one that holds too much goes on", async ({ admin: page, server, browserName }) => {
  const points = Array.from({ length: 60 }, (_, index) => `- Point ${index + 1}`).join("\n");
  const { tab, problems } = await print(page, server, "slides", `# The harbour\nNotes:\nSay hello.\n---\n## Costs\n### Now\n- two\n### Later\n- three\n---\n## Many\n${points}\n---\n# Thanks`);
  await expect(tab.getByText("Say hello.")).toBeHidden();
  await picture(tab, "slides");
  if (browserName === "chromium") {
    const { text, pages } = await pdfOf(tab, "slides");
    expect(new Set(pages.map(String))).toEqual(new Set(["960,540"]));
    expect(pages.length).toBeGreaterThan(4);
    expect(text).toContain("Point 60");
    expect(text).toContain("Thanks");
    expect(text).not.toContain("Say hello.");
  }
  expect(problems).toEqual([]);
});

test("a wide sheet is printed on turned paper, with every column", async ({ admin: page, server, browserName }) => {
  const columns = Array.from({ length: 18 }, (_, index) => `Column${index + 1}`);
  const rows = Array.from({ length: 80 }, (_, index) => columns.map((_name, at) => `r${index + 1}c${at + 1}`).join(","));
  const { tab, problems } = await print(page, server, "sheet", `${columns.join(",")}\n${rows.join("\n")}`);
  await picture(tab, "sheet");
  if (browserName === "chromium") {
    const { text, pages } = await pdfOf(tab, "sheet");
    expect(new Set(pages.map(String))).toEqual(new Set(["792,612"]));
    expect(text).toContain("r80c18");
    expect(text.match(/Column18/g)).toHaveLength(pages.length);
  }
  expect(problems).toEqual([]);
});

test.describe("a hostile page", () => {
  test.use({ hostile: true });
  test("is printed in its own colours, asks nothing and reaches nobody", async ({ admin: page, server }) => {
    const reached: string[] = [];
    const elsewhere = createServer((request, response) => { reached.push(request.url ?? ""); response.writeHead(200, { "access-control-allow-origin": "*" }).end("x"); });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    const other = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}`;
    const { tab, problems, address } = await print(page, server, "html", `<!doctype html><html class="night"><head>
<meta http-equiv="refresh" content="0;url=${other}/refresh"><base href="${other}/base/"><link rel="stylesheet" href="${other}/sheet"><link rel="prefetch" href="${other}/prefetch">
<style>@import "${other}/import"; @\\69mport url(${other}/import2); @font-face { font-family: far; src: url(${other}/font) }
.night #title { color: rgb(10, 120, 30); font-family: far } body.wide { background-color: rgb(250, 240, 200) }
p { background: url("${other}/plain") } p { background: u\\72l(${other}/escaped) } p { background-image: -webkit-image-set("${other}/set" 1x) }
#mark { background: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>') }</style></head>
<body class="wide" onload="prompt('password')"><h1 id="title">Budget</h1><p id="mark" style="border-image: url(${other}/border) 1">Text</p>
<script>prompt("password")</script><script src="/panel-lib/d3.js"></script>
<img src="${other}/image" srcset="${other}/srcset 2x" alt="far" onerror="prompt('password')"><img id="near" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="near">
<iframe src="${other}/iframe"></iframe><object data="${other}/object"></object><embed src="${other}/embed"><video poster="${other}/poster" src="${other}/video"></video>
<form action="${other}/form"><input name="q" autofocus><button>Send</button></form>
<svg width="20" height="20"><image href="${other}/svg-image"/><use href="${other}/use#a"/><a href="${other}/svg-link" target="_self"><text y="10">drawn</text></a><rect width="5" height="5" fill="url(${other}/fill#a)"/></svg>
<a id="out" href="${other}/link" target="_self" ping="${other}/ping">out</a><a id="code" href="javascript:prompt('password')">code</a></body></html>`);
    expect(await tab.evaluate(`[getComputedStyle(document.querySelector("#title")).color, getComputedStyle(document.body).backgroundColor, document.querySelector("#near").naturalWidth, getComputedStyle(document.querySelector("#mark")).backgroundImage.slice(0, 14)]`)).toEqual(["rgb(10, 120, 30)", "rgb(250, 240, 200)", 1, 'url("data:imag']);
    // The app's own sheet is gone, and so is all that could act.
    expect(await tab.evaluate(`[document.querySelectorAll("script, meta[http-equiv], base, link, iframe, frame, object, embed, form, input, video, [onload], [onerror]").length, typeof window.d3, getComputedStyle(document.body).marginLeft]`)).toEqual([0, "undefined", "8px"]);
    expect(await tab.locator("a").evaluateAll((links) => links.map((each) => [each.getAttribute("href") !== null, each.getAttribute("target")]))).toEqual([[true, "_blank"], [true, "_blank"], [false, null]]);
    for (const name of ["out", "drawn", "code"]) await tab.getByText(name, { exact: true }).click();
    await picture(tab, "page");
    // Longer than any of it would take to be tried.
    await tab.waitForTimeout(2000);
    expect(reached).toEqual([]);
    expect(tab.url()).toBe(address);
    // Chromium says so of the copy too that the page is cleaned in, which is never shown.
    expect(problems.filter((problem) => !problem.includes("base-uri"))).toEqual([]);
    expect(page.context().pages()).toHaveLength(2);
    expect(await printed(tab)).toHaveLength(1);
    elsewhere.close();
  });
});
