import { networkInterfaces } from "node:os";
import { type Page, test as plain } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { box, expect, password, send, test } from "./helpers.ts";

/** Stands in for the voices of a device. It says nothing by itself: a test ends each piece. */
function pretendVoices(voices: { name: string; lang: string; localService: boolean }[]): void {
  type Said = { text: string; voice: { name: string }; rate: number; onstart?: () => void; onend?: () => void; onerror?: (event: { error: string }) => void };
  const list = voices.map((voice) => ({ ...voice, voiceURI: voice.name, default: false }));
  const said: string[] = [];
  let queue: Said[] = [];
  const device = Object.assign(new EventTarget(), {
    getVoices: () => list,
    speak: (utterance: Said) => { queue.push(utterance); said.push(`${utterance.voice.name} ${utterance.rate}: ${utterance.text}`); setTimeout(() => utterance.onstart?.()); },
    cancel: () => { for (const each of queue.splice(0)) each.onerror?.({ error: "canceled" }); },
  });
  Object.defineProperties(device, { speaking: { get: () => queue.length > 0 }, pending: { get: () => queue.length > 1 } });
  Object.defineProperty(window, "speechSynthesis", { value: device, configurable: true });
  Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class { text: string; constructor(text: string) { this.text = text; } }, configurable: true });
  Object.assign(window, { device: { said, queue: () => queue.map(({ text }) => text), end: () => queue.shift()?.onend?.() } });
}
const usual = [{ name: "Google US English", lang: "en-US", localService: false }, { name: "Samantha", lang: "en-US", localService: true }, { name: "Daniel", lang: "en-GB", localService: true }, { name: "Anna", lang: "de-DE", localService: true }];
const withVoices = async (page: Page, voices = usual) => { await page.addInitScript(pretendVoices, voices); await page.reload(); await expect(box(page)).toBeVisible(); };
const said = (page: Page) => page.evaluate<string[]>("window.device.said");
const queue = (page: Page) => page.evaluate<string[]>("window.device.queue()");
/** What is said next comes a moment after the last has ended, and an end that comes before it would be lost. */
const end = async (page: Page) => { await expect.poll(() => queue(page)).not.toEqual([]); await page.evaluate("window.device.end()"); };
const button = (page: Page) => page.getByRole("button", { name: "Read aloud" });
const bar = (page: Page) => page.getByRole("group", { name: "Reading aloud" });
const marked = (page: Page) => page.locator("[data-reading]");
async function client(server: TestServer) {
  const ada = new TestClient(server.port);
  await ada.signIn("signin", { username: "ada", password });
  await ada.connect();
  return ada;
}

const first = "I will look that up for you. It is in the notes.";
const second = "## What the notes say\n\nThe report is ready, and it was sent to the team.\n\n| Part | Pages |\n|---|---|\n| Costs | 4 |\n\n```js\nconst pages = 4;\n```\n\nThat is all there is.";

test("a reply is read from its first word to its last, and what is read is marked", async ({ admin: page, script }) => {
  await withVoices(page);
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: second, reasoning: "The person wants the report.\n\nIt is the second one.", delayMs: 60 }
    : { text: first, reasoning: "I have to look into the notes first.\n\nThen I can say it.", calls: [{ name: "find", args: { kind: "files", query: "notes" } }] }));
  await send(page, "what is in the notes?");
  await expect(page.getByRole("article").getByText("The report is ready, and it was sent to the team.", { exact: true })).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await expect(page.getByRole("article").getByText("That is all there is.", { exact: true })).toBeVisible();
  await expect(button(page)).toHaveCount(1);

  const messageBox = () => page.locator(".composer").evaluate((element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height, html: element.outerHTML }; });
  const before = await messageBox();
  await button(page).click();
  await expect(bar(page)).toBeVisible();
  expect(await messageBox()).toEqual(before);
  await expect(bar(page).getByRole("button")).toHaveText(["", "", "", "Stop"]);

  const read: string[] = [];
  while (await bar(page).isVisible()) {
    await expect(marked(page)).toHaveCount(1);
    expect(await marked(page).evaluate((element) => element.closest(".reasoning, .tool, .message-user"))).toBeNull();
    read.push(`${(await marked(page).innerText()).split("\n")[0]} | ${(await queue(page)).join()}`);
    await end(page);
    await page.waitForTimeout(50);
    expect(read.length).toBeLessThan(20);
  }
  expect(read).toEqual([
    `${first} | I will look that up for you.`, `${first} | It is in the notes.`,
    "What the notes say | What the notes say", "The report is ready, and it was sent to the team. | The report is ready, and it was sent to the team.",
    expect.stringMatching(/^Part.*\| Part: Costs, Pages: 4\.$/), "js | Code, 1 line.", "That is all there is. | That is all there is.",
  ]);
  expect((await said(page)).every((each) => each.startsWith("Samantha 1: "))).toBe(true);
  await expect(marked(page)).toHaveCount(0);
  expect(await messageBox()).toEqual(before);
});

test("the bar pauses, moves, changes the speed and stops, and leaving the chat ends it", async ({ admin: page, server, script }) => {
  await withVoices(page);
  script(() => ({ text: "This is one of them. This is two of them.\n\nThis is three of them." }));
  await send(page, "count");
  // By keyboard: not every browser puts the focus on a button that is clicked.
  await button(page).press("Enter");
  const press = (name: string) => bar(page).getByRole("button", { name, exact: true }).click();
  await press("Next");
  await expect.poll(() => queue(page)).toEqual(["This is two of them."]);
  await press("Pause");
  expect(await queue(page)).toEqual([]);
  await expect(marked(page)).toHaveText("This is one of them. This is two of them.");
  await press("Go on");
  await expect.poll(() => queue(page)).toEqual(["This is two of them."]);
  await press("Back");
  await expect.poll(() => queue(page)).toEqual(["This is one of them."]);
  await bar(page).getByRole("combobox", { name: "Speed" }).selectOption("1.25");
  await expect.poll(async () => (await said(page)).at(-1)).toBe("Samantha 1.25: This is one of them.");
  const ada = await client(server);
  expect((await ada.call("settings.get", {})).voice).toEqual({ dictateWith: "auto", language: null, readWith: "device", voice: "", speed: 1.25, pause: 900, interrupt: false });
  await bar(page).getByRole("button", { name: "Stop reading" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(await queue(page)).toEqual([]);

  await button(page).click();
  await expect.poll(() => queue(page)).toHaveLength(1);
  await page.evaluate(() => { location.hash = "#/memory"; });
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => queue(page)).toEqual([]);
});

const long = Array.from({ length: 30 }, (_, index) => `This is paragraph ${index + 1} of the text. ${"It is there to fill the page. ".repeat(4)}`).join("\n\n");
test("the page follows what is read until the person scrolls", async ({ admin: page, script }) => {
  await withVoices(page);
  script(() => ({ text: long }));
  await send(page, "write");
  await button(page).click();
  const next = bar(page).getByRole("button", { name: "Next" });
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
  for (let i = 0; i < 60; i++) await next.click();
  await expect(marked(page)).toContainText("This is paragraph 13 of");
  await expect(marked(page)).toBeInViewport({ ratio: 1 });
  await page.locator(".transcript").hover();
  await page.mouse.wheel(0, -4000);
  await expect(marked(page)).not.toBeInViewport();
  for (let i = 0; i < 6; i++) await end(page);
  await expect(marked(page)).toContainText("This is paragraph 14 of");
  await expect(marked(page)).not.toBeInViewport();
  await next.click();
  await expect(marked(page)).toBeInViewport();
  await page.getByRole("button", { name: "Jump to the latest" }).click();
  await end(page);
  await expect(page.locator(".message-reply p").last()).toBeInViewport();
});

test("a device without a voice of its own for the language says so, and no text goes to one that sends it away", async ({ admin: page, script }) => {
  await withVoices(page, usual.map((voice) => ({ ...voice, localService: false })));
  script(() => ({ text: "Das ist nicht der Weg, den wir gehen." }));
  await send(page, "Weg?");
  await button(page).click();
  const problem = page.getByText("This device has no voice for German. Add one in its settings.");
  await expect(problem).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(await said(page)).toEqual([]);
  await page.locator(".dock").getByRole("button", { name: "Close" }).click();
  await expect(problem).toHaveCount(0);
});

test("a browser without speech has no button, and the settings say so", async ({ admin: page, server }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "speechSynthesis", { value: undefined, configurable: true }); });
  await page.reload();
  await send(page, "hi");
  await expect(page.getByRole("button", { name: "Copy reply" })).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(page.getByText("This browser cannot read aloud.")).toBeVisible();
});

test("a voice is chosen in the settings, among those of the device only", async ({ admin: page, server }) => {
  await withVoices(page);
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  const part = page.getByRole("region", { name: "Speaking and listening" });
  const voice = part.getByLabel("Voice");
  await expect(voice.locator("option")).toHaveText(["Chosen by this device", "Samantha", "Daniel", "Anna"]);
  await voice.selectOption("Daniel");
  await part.getByLabel("Speed").selectOption("0.9");
  const ada = await client(server);
  await expect.poll(async () => (await ada.call("settings.get", {})).voice).toMatchObject({ voice: "Daniel", speed: 0.9 });
  await page.goto(`http://localhost:${server.port}/#/new`);
  await send(page, "hi");
  await button(page).click();
  await expect.poll(() => said(page)).toEqual(["Daniel 0.9: Hello from the model."]);
  await ada.call("settings.update", { voice: { ...(await ada.call("settings.get", {})).voice, voice: "Thomas" } });
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  await expect(voice.locator("option:checked")).toHaveText("Your voice from another device");
});

test("the bar and its words fit, light and dark, and leave the message box alone", async ({ admin: page, server, script }) => {
  await withVoices(page);
  script(() => ({ text: second }));
  await send(page, "what do the notes say?");
  await expect(button(page)).toBeVisible();
  // Without the frame that shows where one types: pressing a button takes it away anyway.
  await page.evaluate("document.activeElement.blur()");
  for (const [width, letters] of [[1280, ""], [390, ""], [320, 'Verdana, "DejaVu Sans", sans-serif']] as const) {
    await page.locator("html").evaluate((root, wide) => root.style.setProperty("--sans", wide), letters);
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      const composer = page.locator(".composer");
      const [before, quiet] = [await composer.boundingBox(), await composer.screenshot()];
      await page.screenshot({ path: `test-results/read-aloud-before-${width}-${colorScheme}.png` });
      await button(page).click();
      await page.mouse.move(0, 0);
      await bar(page).getByRole("button", { name: "Next" }).click();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      expect(await composer.boundingBox()).toEqual(before);
      expect((await composer.screenshot()).equals(quiet)).toBe(true);
      expect(await page.evaluate(() => [...document.querySelectorAll(".dock *, .message-foot *")].filter((each) => { const { left, right, width: own } = each.getBoundingClientRect(); return own > 0 && (left < 0 || right > innerWidth); }).length)).toBe(0);
      await page.screenshot({ path: `test-results/read-aloud-${width}-${colorScheme}.png` });
      for (let i = 0; i < 2; i++) await bar(page).getByRole("button", { name: "Next" }).click();
      await page.screenshot({ path: `test-results/read-aloud-code-${width}-${colorScheme}.png` });
      await bar(page).getByRole("button", { name: "Stop reading" }).click();
      await page.evaluate("document.activeElement.blur()");
    }
  }
  await page.goto(`http://localhost:${server.port}/#/settings/general`);
  const part = page.getByRole("region", { name: "Speaking and listening" });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await part.scrollIntoViewIfNeeded();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `test-results/read-aloud-settings-${width}-${colorScheme}.png` });
    }
  }
});

const address = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address;
plain("a reply is read at the machine's own address, without https", async ({ page }) => {
  plain.skip(!address, "this machine has no network");
  const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" }, script: () => ({ text: "Hello from the model." }) });
  try {
    await page.addInitScript(pretendVoices, usual);
    await page.goto(`http://${address}:${server.port}/`);
    expect(await page.evaluate("window.isSecureContext")).toBe(false);
    await page.getByLabel(/setup code/i).fill(server.setupCode());
    await page.getByLabel(/^username/i).fill("ada");
    const fields = page.locator("input[type=password]");
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(password);
    await page.keyboard.press("Enter");
    await send(page, "hi");
    await button(page).click();
    expect(await said(page)).toEqual(["Samantha 1: Hello from the model."]);
    await expect(marked(page)).toHaveText("Hello from the model.");
  } finally { await server.stop(); }
});
