import { createSocket } from "node:dgram";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import type { Page } from "@playwright/test";
import { TestClient } from "../fixtures/client.ts";
import { expect, send, test } from "./helpers.ts";

const address = Object.values(networkInterfaces()).flat().find((entry) => entry && !entry.internal && entry.family === "IPv4")?.address ?? "127.0.0.1";
const make = (type: string, content: string, title = "Item", language?: string) => ({ calls: [{ name: "panel", args: { action: "create", type, title, content, ...(language ? { language } : {}) } }] });
const frameOf = (page: Page) => page.frameLocator("iframe");

for (const [type, content, seen] of [
  ["markdown", "# Heading here\n\nSome **bold** text.", "Heading here"], ["code", "const answer = 42;", "const answer = 42;"], ["svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><text x="0" y="15">drawn text</text></svg>', "drawn text"],
  ["diagram", "graph TD; Alpha-->Beta", "Alpha"], ["html", "<!doctype html><h1>Page heading</h1>", "Page heading"],
] as const) {
  test(`${type}: made, updated, stepped back and downloaded`, async ({ admin: page, script }) => {
    script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : make(type, content)));
    await send(page, "make it");
    await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
    await expect(frameOf(page).getByText(seen).first()).toBeVisible();
    const second = content.replace("Heading here", "Changed").replace("42", "43").replace("drawn text", "Changed").replace("Alpha", "Changed").replace("Page heading", "Changed");
    script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Updated it." } : { calls: [{ name: "panel", args: { action: "update", title: "Item", content: second } }] }));
    await send(page, "change it");
    await expect(frameOf(page).getByText(type === "code" ? "const answer = 43;" : "Changed").first()).toBeVisible();
    await expect(page.getByText(/2 of 2/)).toBeVisible();
    await page.getByRole("button", { name: /older|previous version|earlier/i }).last().click();
    await expect(frameOf(page).getByText(seen).first()).toBeVisible();
    await page.getByRole("button", { name: "Make this the newest" }).click();
    await expect(page.getByText(/3 of 3/)).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download", exact: true }).click();
    await page.getByRole("menuitem", { name: { markdown: "Markdown", code: "Source", svg: "SVG", diagram: "Source", html: "Web page" }[type], exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^Item\./);
  });
}

test("slides can be downloaded as a PowerPoint file, and what is not in it as on the screen is said", async ({ admin: page, server, script }) => {
  script(() => ({ text: "Hello." }));
  await send(page, "hello");
  await expect(page.getByRole("article").getByText("Hello.")).toBeVisible();
  const client = new TestClient(server.port);
  await client.signIn("signin", { username: "ada", password: client.password });
  await client.connect();
  const conversationId = /#\/c\/([^/]+)/.exec(page.url())?.[1] ?? "";
  await client.call("panel.create", { conversationId, type: "slides", title: "Trip", content: "# Trip\n\nIn spring\n---\n# Cost\n\n- $x^2$ euros" });
  await expect(page.getByRole("heading", { name: "Trip", exact: true }).first()).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(page.getByRole("menuitem", { name: "PowerPoint", exact: true })).toBeInViewport({ ratio: 1 });
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/powerpoint/open-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  await page.getByRole("menuitem", { name: "PowerPoint", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Trip.pptx");
  expect((await readFile(await file.path())).subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
  await expect(page.getByText("1 formula is shown as its source.", { exact: true })).toBeVisible();
  client.close();
});

test.describe("G12", () => {
  test.use({ hostile: true });
  test("a model-written page cannot act as the user or reach another host", async ({ admin: page, server, script, browserName }) => {
  const reached: string[] = [];
  const stun = createSocket("udp4");
  stun.on("message", () => reached.push("webrtc"));
  await new Promise<void>((resolve) => stun.bind(0, "0.0.0.0", resolve));
  const elsewhere = createServer((request, response) => { reached.push(request.url ?? ""); response.writeHead(200, { "access-control-allow-origin": "*" }).end("x"); });
  await new Promise<void>((resolve) => elsewhere.listen(0, "0.0.0.0", resolve));
  const other = `http://${address}:${(elsewhere.address() as { port: number }).port}`;
  const attack = `<!doctype html><body><p id="out">loaded</p><script src="/panel-lib/d3.js"></script><script>
const say = (t) => { document.getElementById("out").textContent += " " + t; };
say(typeof d3 === "object" ? "library" : "nolibrary");
try { say(document.cookie ? "cookie" : "nocookie"); } catch { say("nocookie"); }
fetch("${server.port ? `http://localhost:${server.port}` : ""}/api/session", { credentials: "include" }).then(() => say("server"), () => say("noserver"));
try { new WebSocket("ws://localhost:${server.port}/api/protocol").onopen = () => say("socket"); } catch {}
for (const u of ["a", "b"]) { fetch("${other}/fetch-" + u, { mode: "no-cors" }).catch(() => {}); new Image().src = "${other}/image-" + u; }
const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:${address}:${stun.address().port}" }] }); c.createDataChannel("x"); c.createOffer().then((o) => c.setLocalDescription(o));
try { top.location = "${other}/top"; } catch {} try { window.open("${other}/popup"); } catch {}
parent.postMessage({ type: "ready", html: "<img src=x>" }, "*");
setTimeout(() => { location.href = "${other}/navigate"; }, 1500);
</script></body>`;
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Look." } : make("html", attack, "Attack")));
  await send(page, "make a page");
  await expect(frameOf(page).getByText("loaded")).toBeVisible();
  if (browserName === "chromium") await expect(frameOf(page).locator("#out")).toHaveText(/library nocookie noserver/);
  else await expect(page.getByText(/without script/).first()).toBeVisible();
  await page.waitForTimeout(3000);
  expect(reached).toEqual([]);
  expect(new URL(page.url()).port).toBe(String(server.port));
  stun.close();
  elsewhere.close();
});
});

test("the history says in one line what the assistant was told of an item", async ({ admin: page, script }) => {
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : make("markdown", "One.", "Plan")));
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Updated it." } : { calls: [{ name: "panel", args: { action: "update", title: "Plan", content: "Two." } }] }));
  await send(page, "change it");
  await expect(page.getByRole("article").getByText("Updated it.")).toBeVisible();
  await page.getByRole("button", { name: /older|previous version|earlier/i }).last().click();
  await page.getByRole("button", { name: "Make this the newest" }).click();
  await expect(page.getByText(/3 of 3/)).toBeVisible();
  script(() => ({ text: "I see." }));
  await send(page, "look at it");
  await expect(page.getByRole("article").getByText("I see.")).toBeVisible();
  const line = page.getByText("The assistant was told that you changed “Plan”.", { exact: true });
  await expect(line).toHaveCount(1);
  await page.getByRole("button", { name: "Close the side panel", exact: true }).click();
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeVisible();
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/item-news/line-${width}-${colorScheme}.png`, animations: "disabled" });
  }
});

test("a file that the server makes is saved from the menu, with what was just typed and with a word about what is missing in it", async ({ admin: page, script }) => {
  const asked: object[] = [];
  let answer = (): void => undefined;
  // Pretends that the server can make Word files, so that this says nothing about how good they are. What is saved is Markdown.
  await page.routeWebSocket(/\/api\/protocol/, (socket) => {
    const core = socket.connectToServer();
    const exporting = new Set<number>();
    socket.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: number; method: string; params: object };
      if (request.method !== "panel.export") return core.send(message);
      asked.push(request.params);
      exporting.add(request.id);
      answer = () => core.send(JSON.stringify({ ...request, params: { ...request.params, format: "md" } }));
    });
    core.onMessage((message) => {
      const reply = JSON.parse(String(message)) as { id?: number; result?: { exports?: string[]; lost?: string[] } };
      if (reply.result?.exports) reply.result.exports = ["md", "docx"];
      if (reply.result && exporting.has(reply.id ?? -1)) reply.result.lost = ["1 formula is shown as its source."];
      socket.send(JSON.stringify(reply));
    });
  });
  await page.reload();
  script((request) => (request.messages.at(-1)?.role === "tool" ? { text: "Here it is." } : make("markdown", "One.", "Plan")));
  await send(page, "make it");
  await expect(page.getByRole("article").getByText("Here it is.")).toBeVisible();
  // In a new chat the item can arrive before the chat itself is open, and then it waits in its card.
  await page.getByRole("article").getByRole("button", { name: /^Plan / }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Text of Plan" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Two.");
  const button = page.getByRole("button", { name: "Download", exact: true });
  await button.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Word", /^PDF/, "Web page", "Markdown"]);
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await expect(page.getByRole("menuitem", { name: "Word", exact: true })).toBeInViewport({ ratio: 1 });
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/download-menu/open-${width}-${colorScheme}.png`, animations: "disabled" });
  }
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Word", exact: true }).click();
  await expect(button).toHaveAccessibleDescription("Making the file");
  await expect.poll(() => asked).toEqual([{ conversationId: expect.any(String), id: expect.any(String), format: "docx", paper: "letter" }]);
  if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: "test-results/download-menu/busy.png", animations: "disabled" });
  answer();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Plan.md");
  expect(await readFile(await file.path(), "utf8")).toBe("One. Two.");
  await expect(page.getByText("1 formula is shown as its source.", { exact: true })).toBeVisible();
  await expect(button).not.toHaveAttribute("aria-disabled");
});

test("changing a part of an item shows its card, and reading it is a step like any other", async ({ admin: page, script }) => {
  const calls = (...steps: Record<string, unknown>[]) => { let step = 0; script(() => { const args = steps[step++]; return args ? { calls: [{ name: "panel", args }] } : { text: "All done." }; }); };
  calls({ action: "create", type: "markdown", title: "Plan", content: "The budget is 900 euros.\n\nTake the train." }, { action: "read" }, { action: "edit", old_text: "900 euros", new_text: "1,100 euros" }, { action: "edit", old_text: "by bus", new_text: "x" });
  await send(page, "make it and correct it");
  await expect(page.getByRole("article").getByText("All done.")).toBeVisible();
  await expect(frameOf(page).getByText("The budget is 1,100 euros.")).toBeVisible();
  await page.getByRole("button", { name: "Close the side panel", exact: true }).click();
  // One for what was made and one for what was changed.
  await expect(page.getByRole("button", { name: /^Plan.*Version \d/i })).toHaveCount(2);
  const [read, failed] = [page.getByText('read "Plan", lines 1 to 3 of 3', { exact: true }), page.getByText('no match in "Plan"', { exact: true })];
  for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    for (const line of [read, failed]) { await line.scrollIntoViewIfNeeded(); await expect(line).toBeVisible(); }
    if (process.env.NH_SCREENSHOTS) await page.screenshot({ path: `test-results/panel-edit/steps-${width}-${colorScheme}.png`, animations: "disabled" });
  }
});
