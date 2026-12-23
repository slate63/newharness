import type { Page, Route } from "@playwright/test";
import { expect, send, test } from "./helpers.ts";

const fence = "```";
const code = `// Greets everybody\nconst names: string[] = ["Ada", "<b>Bob</b>"];\nfor (const name of names) console.log(\`Hello \${name}\`, 42);`;
const pythonCode = "def twice(n):\n    return n * 2  # doubled";
const inside = (text: string, before: string): string => text.split("\n").map((line) => `${before}${line}`).join("\n");

const reply = (page: Page) => page.getByRole("article", { name: "Assistant" }).last();
const block = (page: Page) => reply(page).locator("figure.code pre").first();
const height = async (page: Page, selector: string): Promise<number> => (await reply(page).locator(selector).first().boundingBox())?.height ?? 0;
/** Holds the worker that finds the colours back until the function it gives is called. */
async function holdColours(page: Page): Promise<() => Promise<void>> {
  const held: Route[] = [];
  let open = false;
  await page.route(/colour-worker/, (route) => { if (open) return route.continue(); held.push(route); });
  return async () => { open = true; await Promise.all(held.map((route) => route.continue())); };
}

test("code in a reply gets its colours without moving anything", async ({ admin: page, script }) => {
  const release = await holdColours(page);
  script(() => ({ text: `Here:\n\n${fence}typescript\n${code}\n${fence}\n\nIn a list:\n\n- One\n\n  ${fence}python\n${inside(pythonCode, "  ")}\n  ${fence}\n\n> ${fence}ts\n${inside(code, "> ")}\n> ${fence}\n\n${fence}nolanguage\nconst plain = 1;\n${fence}\n\nThe end.` }));
  await send(page, "go");
  await expect(reply(page).getByText("The end.")).toBeVisible();
  await expect(reply(page).getByRole("button", { name: "Copy reply" })).toBeVisible();
  const selectors = ["figure.code pre", "li pre", "blockquote pre", ".markdown"];
  const heights = () => Promise.all(selectors.map((selector) => height(page, selector)));
  const before = await heights();
  expect(await block(page).textContent()).toBe(code);
  await expect(reply(page).locator("[class^=code-]:not(.code-head)")).toHaveCount(0);

  await release();
  await expect(block(page).locator(".code-keyword", { hasText: /^const$/ })).toHaveCount(2);
  await expect(block(page).locator(".code-comment")).toHaveText("// Greets everybody");
  await expect(reply(page).locator("li pre .code-keyword", { hasText: "def" })).toHaveCount(1);
  await expect(reply(page).locator("blockquote pre .code-keyword", { hasText: "const" })).toHaveCount(2);
  expect(await heights()).toEqual(before);
  expect(await block(page).textContent()).toBe(code);
  expect(await reply(page).locator("li pre").textContent()).toBe(`${pythonCode}\n`);
  expect(await reply(page).locator("blockquote pre").textContent()).toBe(`${code}\n`);
  // What looks like markup is text, and a language that nobody knows stays as it was.
  await expect(reply(page).locator("pre b")).toHaveCount(0);
  await expect(reply(page).locator("figure.code").nth(1).locator("pre span")).toHaveCount(0);
});

test("copying coloured code gives the source", async ({ admin: page, script, browserName }) => {
  if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  script(() => ({ text: `${fence}typescript\n${code}\n${fence}\n\n1. In a list:\n\n   ${fence}typescript\n${inside(code, "   ")}\n   ${fence}` }));
  await send(page, "go");
  await expect(block(page).locator(".code-keyword").first()).toBeVisible();
  await expect(reply(page).locator("li pre .code-keyword").first()).toBeVisible();
  for (const pre of ["figure.code pre", "li pre"]) {
    const selected = await page.evaluate<string>(`getSelection().selectAllChildren(document.querySelector("article ${pre}")); getSelection().toString()`);
    expect(selected.trimEnd()).toBe(code);
  }
  if (browserName !== "chromium") return;
  const copied = () => page.evaluate<string>("navigator.clipboard.readText()");
  await reply(page).getByRole("button", { name: "Copy code" }).click();
  await expect.poll(copied).toBe(code);
  await reply(page).locator("li").getByRole("button", { name: "Copy" }).click();
  await expect.poll(copied).toBe(`${code}\n`);
});

type Seen = { jobs: { at: number; length: number }[]; frames: { text: string; height: number; coloured: boolean }[] };
/** Notes what the worker is asked, and after every change what the first code on the page looks like. */
async function watch(page: Page, selector: string): Promise<void> {
  await page.evaluate(`(() => {
    const seen = window.seen = { jobs: [], frames: [] };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message) { seen.jobs.push({ at: performance.now(), length: message.text.length }); return post.apply(this, arguments); };
    const look = () => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (element) {
        const first = element.querySelector(".code-keyword");
        const now = { text: element.textContent, height: element.getBoundingClientRect().height, coloured: first?.textContent === "const" };
        const last = seen.frames.at(-1);
        if (!last || last.text !== now.text || last.height !== now.height || last.coloured !== now.coloured) seen.frames.push(now);
      }
    };
    new MutationObserver(look).observe(document.body, { childList: true, characterData: true, subtree: true });
  })()`);
}
const seen = (page: Page) => page.evaluate<Seen>("window.seen");

/** How much was written when the first colours came. They must never go again. */
function keepsColours(frames: Seen["frames"]): number {
  const first = frames.findIndex(({ coloured }) => coloured);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(frames.slice(first).filter(({ coloured }) => !coloured).map(({ text }) => text.length)).toEqual([]);
  return frames[first]?.text.length ?? 0;
}

const line = (index: number): string => `const value${index} = "text ${index}"; // number ${index}`;
const lines = (count: number): string => Array.from({ length: count }, (_, index) => line(index)).join("\n");

for (const { name, selector, wrap } of [
  { name: "a block", selector: "article figure.code pre", wrap: (text: string) => `${fence}ts\n${text}\n${fence}\n\nThe end.` },
  { name: "a block in a list", selector: "article li pre", wrap: (text: string) => `- Look:\n\n  ${fence}ts\n${inside(text, "  ")}\n  ${fence}\n- The end.` },
]) {
  test(`${name} that is being written keeps every character and its colours`, async ({ admin: page, script }) => {
    const source = lines(40);
    script(() => ({ text: wrap(source), delayMs: 12 }));
    await watch(page, selector);
    await send(page, "go");
    await expect(reply(page).getByText("The end.")).toBeVisible({ timeout: 20_000 });
    await expect(reply(page).getByRole("button", { name: "Copy reply" })).toBeVisible();
    await expect(page.locator(selector).locator(".code-comment")).toHaveCount(40);
    const { frames, jobs } = await seen(page);

    expect(frames.length).toBeGreaterThan(20);
    // The closing fence arrives in pieces, so its beginning may stand at the end for a moment.
    for (const { text } of frames) expect(source.startsWith(text.replace(/\n?`*\s*$/, "").trimEnd()), JSON.stringify(text.slice(-60))).toBe(true);
    expect(frames.at(-1)?.text.trimEnd()).toBe(source);
    // Colours come while it is written and never go again, also when the finished reply takes the place of the growing one.
    expect(keepsColours(frames)).toBeLessThan(source.length / 2);
    // One line more is the closing fence before it is known as one.
    frames.forEach(({ height: now }, index) => expect(now).toBeGreaterThanOrEqual((frames[index - 1]?.height ?? 0) - 25));
    // A pause of 300 ms between two jobs. Only the finished text does not wait, and the first job is sent late, when the worker has loaded.
    const early = jobs.filter(({ length }) => length < source.length).slice(1);
    const gaps = early.slice(1).map(({ at }, index) => at - (early[index]?.at ?? 0));
    expect(gaps.length).toBeGreaterThan(2);
    expect(Math.min(...gaps)).toBeGreaterThan(250);
  });
}

test("a long block gets colours for its beginning while it is written, and for the rest at the end", async ({ admin: page, script }) => {
  const source = lines(500);
  expect(source.length).toBeGreaterThan(21_000);
  script(() => ({ text: `${fence}ts\n${source}\n${fence}\n\nThe end.`, delayMs: 1 }));
  await watch(page, "article figure.code pre");
  await send(page, "go");
  await expect(reply(page).getByText("The end.")).toBeVisible({ timeout: 40_000 });
  await expect(block(page).locator(".code-comment")).toHaveCount(500);
  expect(await block(page).textContent()).toBe(source);
  const { frames, jobs } = await seen(page);
  expect(keepsColours(frames)).toBeLessThan(source.length / 2);
  const lengths = jobs.map(({ length }) => length);
  expect(lengths.at(-1)).toBe(source.length);
  expect(lengths.filter((length) => length < source.length).length).toBeGreaterThan(2);
  expect(Math.max(...lengths.filter((length) => length < source.length))).toBeLessThanOrEqual(20_000);
});
