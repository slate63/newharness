import type { Page, Route } from "@playwright/test";
import type { TestServer } from "../fixtures/server.ts";
import { box, expect, send, test } from "./helpers.ts";

type Change = { path: string; diff: string };
/** Opens agent work in which files were changed before. */
async function show(page: Page, server: TestServer, changes: Change[]): Promise<void> {
  const { services } = server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const model = services.connections.defaultModel(space.id);
  if (!model) throw new Error("There is no model.");
  const { id } = space.createConversation({ kind: "agent", pinned: false, incognito: false, projectId: null, workspaceId: null, model, window: "agent", effort: "off", mode: "ask", instructions: "", title: "Changes" });
  space.conversations.append(id, "user", { text: "go", attachments: [] });
  space.conversations.append(id, "assistant", { text: "", reasoning: "", toolCalls: changes.map(({ path }, index) => ({ id: `c${index}`, name: "edit", arguments: JSON.stringify({ path }) })), model: "m", finish: "tools" });
  for (const [index, detail] of changes.entries()) space.conversations.append(id, "tool", { callId: `c${index}`, name: "edit", ok: true, text: "Changed.", summary: "changed", detail: { ...detail, created: false } });
  space.conversations.append(id, "assistant", { text: "All changed.", reasoning: "", toolCalls: [], model: "m", finish: "stop" });
  await page.goto(`http://localhost:${server.port}/#/c/${id}`);
  await expect(page.getByRole("article").getByText("All changed.")).toBeVisible();
}
const diffOf = (page: Page, path: string) => page.locator(`.diff[aria-label$="/${path}"]`);
const colourOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).color);

const small = `@@ -1,4 +1,6 @@
 import { readFile } from "node:fs/promises";
-const retries = 3; // was enough
-export const name = "<b>old</b>";
+/*
+const retries = 5;
+*/
+export const name = "<b>new</b>";
 export async function load(path: string) {
@@ -40,3 +42,4 @@ export class Store {
   return value;
+/** Begins here and ends outside of the passage.
@@ -80,2 +83,2 @@
-const last = 1;
+const last = 2;
\\ No newline at end of file
`;

test("a diff has the colours of its language, and its signs stay clear", async ({ admin: page, server }) => {
  await show(page, server, [{ path: "/workspace/load.ts", diff: small }, { path: "/workspace/notes.txt", diff: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n" }]);
  const diff = diffOf(page, "load.ts");
  const removed = diff.locator(".diff-removed");
  await expect(removed.first().locator(".code-keyword")).toHaveText("const");
  await expect(removed.first().locator(".code-comment")).toHaveText("// was enough");
  // The comment is opened on one side only, and the one that stays open ends with its passage.
  await expect(diff.locator(".diff-added .code-comment")).toHaveText(["/*", "const retries = 5;", "*/", "/** Begins here and ends outside of the passage."]);
  await expect(removed.last().locator(".code-keyword")).toHaveText("const");
  await expect(diff.locator(".diff-added").last().locator(".code-number")).toHaveText("2");
  await expect(diff.locator(".diff-place [class^=code-], .diff-note [class^=code-], b")).toHaveCount(0);
  await expect(diffOf(page, "notes.txt").locator("[class^=code-]")).toHaveCount(0);
  // Without any colour the sign still tells what was added and removed.
  expect(await diff.locator(".diff-added .diff-text, .diff-removed .diff-text").allTextContents()).toEqual(small.split("\n").filter((line) => /^[+-]/.test(line)).map((line) => `${line}\n`));
  const usual = await colourOf(page, ".diff");
  for (const kind of ["added", "removed"]) {
    expect(await colourOf(page, `.diff-${kind} .diff-text`)).toBe(usual);
    expect(await colourOf(page, `.diff-${kind} .diff-sign`)).not.toBe(usual);
  }
});

test("a change that waits for an answer is coloured too, though its name is a question", async ({ admin: page, server, script }) => {
  await page.goto(`http://localhost:${server.port}/#/agent`);
  await expect(box(page)).toBeVisible();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Written." } : { calls: [{ name: "write", args: { path: "hello.py", content: "def hello():\n    return 1\n" } }] }));
  await send(page, "write hello.py");
  await expect(page.getByRole("region", { name: "Waiting for you" }).locator(".diff .code-keyword")).toHaveText(["def", "return"]);
});

const lines = (count: number, from = 0): string => Array.from({ length: count }, (_, index) => `${index % 7 ? "+" : "-"}const value${from + index} = "text"; // ${index}\n`).join("");

test("very long diffs and many of them get their colours where they are seen, and nothing moves", async ({ admin: page, server }) => {
  const long = Array.from({ length: 125 }, (_, index) => `@@ -${index * 200 + 1},15 +${index * 200 + 1},85 @@\n${lines(100, index * 100)}`).join("");
  expect(long.length).toBeGreaterThan(390_000);
  const held: Route[] = [];
  let open = false;
  await page.route(/colour-worker/, (route) => { if (open) return route.continue(); held.push(route); });
  await show(page, server, [{ path: "/workspace/long.ts", diff: long }, ...Array.from({ length: 30 }, (_, index) => ({ path: `/workspace/many${index}.ts`, diff: `@@ -1,3 +1,11 @@\n${lines(12)}` }))]);
  const diff = diffOf(page, "long.ts");
  const many = diffOf(page, "many29.ts");
  await page.locator("summary").filter({ hasText: "/long.ts" }).click();
  await many.scrollIntoViewIfNeeded();
  const size = () => page.evaluate<number[]>(`[...document.querySelectorAll(".diff"), document.querySelector(".diff").closest("article")].flatMap((element) => [element.scrollHeight, element.scrollWidth, element.offsetHeight])`);
  const before = await size();
  expect(before[0]).toBeGreaterThan(200_000);
  await expect(page.locator(".diff [class^=code-]")).toHaveCount(0);

  open = true;
  await Promise.all(held.map((route) => route.continue()));
  await expect(many.locator(".code-keyword")).toHaveCount(12);
  await diff.scrollIntoViewIfNeeded();
  await expect(diff.locator(".code-keyword").first()).toBeVisible();
  await diff.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(diff.locator(".diff-line").last().locator(".code-keyword")).toHaveCount(1);
  expect(await size()).toEqual(before);
  // What was never seen has no colours, so the page holds no more of them than it has to.
  expect(await diff.locator(".diff-line:has([class^=code-])").count()).toBeLessThan(1500);
  await expect(diff.locator(".diff-line").nth(6000).locator("[class^=code-]")).toHaveCount(0);
});
