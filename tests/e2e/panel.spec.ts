import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import type { Page } from "@playwright/test";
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
    await page.getByRole("button", { name: /^download/i }).click();
    expect((await download).suggestedFilename()).toMatch(/^Item\./);
  });
}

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
