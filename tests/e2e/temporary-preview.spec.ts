import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Transform } from "node:stream";
import { expect, test } from "@playwright/test";
import { rewriteCss, rewriteHtml, rewriteScript } from "../../packages/core/src/preview/rewrite.ts";
import { previewHeaders } from "../../packages/core/src/web/policies.ts";

const P = "/preview/TTTT";
async function run(stream: Transform, text: string, size: number): Promise<string> {
  const out: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => out.push(chunk));
  const ended = new Promise((resolve, reject) => { stream.on("end", resolve); stream.on("error", reject); });
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += size) stream.write(bytes.subarray(at, at + size));
  stream.end();
  await ended;
  return Buffer.concat(out).toString("utf8");
}

test("the text of a page", async () => {
  const page = `<!doctype html><html><head><title>é</title><link rel="stylesheet" href="/a.css"><script type="importmap">{"imports":{"x":"/x.js"}}</script></head><body>
<img src="/a.png" srcset="/a.png 1x, /b.png 2x"><a href="//x.org/a.js">1</a><a href="#a">2</a><img src="data:image/png;base64,AA"><script src="a.js"></script><form action="/send"><button formaction="/other">b</button></form>
<video poster="/p.png"></video><object data="/o.svg"></object><a href="${P}/twice.html">3</a><meta http-equiv="refresh" content="5; url=http://example.org/"><meta http-equiv="refresh" content="5; url=/next"><p>Call location.reload() now.</p></body></html>`;
  const whole = await run(rewriteHtml(P, "docs"), page, 1 << 20);
  for (const size of [1, 7, 64]) expect(await run(rewriteHtml(P, "docs"), page, size)).toBe(whole);
  console.log(whole);
  for (const part of [`href="${P}/a.css"`, `src="${P}/a.png"`, `srcset="${P}/a.png 1x, ${P}/b.png 2x"`, `href="//x.org/a.js"`, `href="#a"`, `src="data:image/png;base64,AA"`, `src="a.js"`, `action="${P}/send"`, `formaction="${P}/other"`, `poster="${P}/p.png"`, `data="${P}/o.svg"`, `href="${P}/twice.html"`, `url=${P}/next`, "Call location.reload() now.", `<base href="${P}/docs/">`, `"x":"${P}/x.js"`, "<title>é</title>"]) expect(whole).toContain(part);
  expect(whole).not.toContain("example.org");
  expect(whole.indexOf("/panel-lib/preview.js")).toBeLessThan(whole.indexOf("<title>"));
  for (const size of [1, 5, 4096]) {
    expect(await run(rewriteCss(P), `@import "/b.css"; a{background:url(/i.png)} b{background:url("//x.org/i.png")}`, size)).toBe(`@import "${P}/b.css"; a{background:url(${P}/i.png)} b{background:url("//x.org/i.png")}`);
    expect(await run(rewriteScript(P), `const location2 = 1; window.location.href = "/a"; location.reload(); let x = { location: 1 };`, size)).toBe(`const location2 = 1; __nhPreview.href = "/a"; __nhPreview.reload(); let x = { location: 1 };`);
  }
});

test("a page in its frame", async ({ page }) => {
  const asked: string[] = [];
  const files: Record<string, [string, string]> = {
    "/index.html": ["text/html", `<!doctype html><title>t</title><body><p id="out">-</p><img id="i"><script>localStorage.setItem("k","v"); localStorage.z = "1";</script><script type="module" src="/main.js"></script></body>`],
    "/main.js": ["text/javascript", `import { n } from "/lib/n.js";
const got = await fetch("/api/x", { credentials: "include" }).then((r) => r.text());
const xhr = await new Promise((done) => { const x = new XMLHttpRequest(); x.withCredentials = true; x.open("GET", "/api/y"); x.onload = () => done(x.responseText); x.send(); });
document.getElementById("i").src = "/late.png";
document.body.insertAdjacentHTML("beforeend", '<img src="/markup.png">');
document.cookie = "a=b; path=/";
const worker = await new Promise((done) => { const w = new Worker("/w.js"); w.onmessage = (e) => done(e.data); w.onerror = (e) => done("worker failed " + e.message); });
document.getElementById("out").textContent = [n, got, xhr, location.pathname, localStorage.getItem("k"), localStorage.getItem("z"), document.cookie, worker].join("|");
console.error("it", "broke");
setTimeout(() => { throw new Error("thrown later"); }, 0);`],
    "/lib/n.js": ["text/javascript", "export const n = 7;"], "/w.js": ["text/javascript", `postMessage("worker")`], "/api/x": ["text/plain", "X"], "/api/y": ["text/plain", "Y"],
    "/move.html": ["text/html", `<!doctype html><body><p>moving</p><script>setTimeout(() => { window.location.href = "/there.html"; }, 100)</script></body>`], "/there.html": ["text/html", "<!doctype html><body><p>arrived</p></body>"],
  };
  const server = createServer((request, response) => {
    void (async () => {
      const { port } = server.address() as AddressInfo;
      const origin = `http://localhost:${port}`;
      const path = (request.url ?? "").split("?")[0] ?? "";
      asked.push(path);
      if (path === "/panel-lib/preview.js") return response.writeHead(200, { "content-type": "text/javascript", "access-control-allow-origin": "*" }).end(readFileSync(new URL("../../apps/web/dist/panel-lib/preview.js", import.meta.url)));
      if (path.startsWith("/outer/")) return response.writeHead(200, { "content-type": "text/html" }).end(`<script>window.heard=[];addEventListener("message",(e)=>heard.push(e.data))</script><iframe sandbox="allow-scripts" src="${P}/${path.slice(7)}"></iframe>`);
      const file = path.startsWith(P) ? files[path.slice(P.length)] : undefined;
      const headers = previewHeaders({ origin, panelOrigin: origin, token: "TTTT", scripts: true, forms: false });
      if (!file) return response.writeHead(404, headers).end();
      const [type, text] = file;
      response.writeHead(200, { ...headers, "content-type": type }).end(type === "text/html" ? await run(rewriteHtml(P, ""), text, 50) : type === "text/javascript" ? await run(rewriteScript(P), text, 50) : text);
    })();
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  page.on("console", (message) => console.log("console:", message.text()));
  page.on("pageerror", (error) => console.log("pageerror:", error.message));
  try {
    await page.goto(`${origin}/outer/index.html`);
    const out = page.frameLocator("iframe").locator("#out");
    await expect(out).not.toHaveText("-").catch(() => undefined);
    await page.waitForTimeout(1500);
    const heard = JSON.stringify(await page.evaluate("window.heard"));
    console.log("asked", asked.join(" "), "\nheard", heard);
    await expect(out).toHaveText("7|X|Y|/index.html|v|1|a=b|worker");
    for (const path of ["/late.png", "/markup.png", "/api/x", "/api/y"]) { expect(asked).toContain(P + path); expect(asked).not.toContain(path); }
    expect(heard).toContain("it broke");
    expect(heard).toContain("thrown later");
    expect(heard).toContain('"path":"/index.html"');
    expect(heard).not.toContain("TTTT");
    await page.goto(`${origin}/outer/move.html`);
    await expect(page.frameLocator("iframe").getByText("arrived")).toBeVisible();
    await page.goto(`${origin}${P}/index.html`, { waitUntil: "commit" });
    await expect(page.locator("body")).toHaveText("Open this from the workspace.");
  } finally { server.closeAllConnections(); server.close(); }
});
