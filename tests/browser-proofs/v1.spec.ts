// TEMPORARY: usual development servers in the preview, through the real sandbox and its door. Taken out again.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type FrameLocator, type Page, test } from "@playwright/test";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";
import { type Runner, startRunner } from "./on-runner.ts";

let server: TestServer, ada: TestClient, desk: Runner;
const failed: string[] = [];
let kind = "";
async function check(name: string, act: () => Promise<unknown>): Promise<void> {
  try { await act(); console.log(`V1 ${kind} | ${name}: works`); } catch (error) {
    failed.push(`${kind} ${name}`);
    console.log(`V1 ${kind} | ${name}: FAILED ${String((error as Error).message).replaceAll("\u001b", "").slice(0, 700)}`);
  }
}
const origin = () => `http://nas.local:${server.port}`;
test.beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); desk = await startRunner(server, ada); });
test.afterAll(async () => { await desk.holder.close(); await server.stop(); });
test.beforeEach(({ browserName }) => { test.skip(browserName !== "chromium"); test.setTimeout(400_000); failed.length = 0; });

const asked: string[] = [];
async function signIn(page: Page): Promise<void> {
  page.setDefaultTimeout(20_000);
  asked.length = 0;
  page.on("response", (response) => { if (response.url().includes("/preview/") && asked.length < 150) asked.push(`${response.status()} ${new URL(response.url()).pathname.replace(/^\/preview\/[^/]+/, "")}${new URL(response.url()).search}`); });
  page.on("requestfailed", (request) => { if (asked.length < 150) asked.push(`FAILED ${request.url().slice(0, 200)} ${request.failure()?.errorText}`); });
  page.on("websocket", (socket) => { if (asked.length > 150) return; asked.push(`SOCKET ${socket.url()}`); socket.on("framereceived", ({ payload }) => { if (asked.length < 150) asked.push(`  heard ${String(payload).slice(0, 200)}`); }); socket.on("socketerror", (error) => asked.push(`  socket error ${error}`)); });
  let errors = 0;
  page.on("pageerror", (error) => { if (errors++ < 6) console.log(`  ${kind} page error: ${error.stack?.slice(0, 1200)}`); });
  let lines = 0;
  page.on("console", (message) => { if (/bluetooth|webrtc|Opener/.test(message.text()) || lines++ > 40) return; if (["error", "warning"].includes(message.type())) console.log(`  ${kind} console: ${message.text().slice(0, 400)}`); });
  await page.goto(`${origin()}/`);
  await page.getByLabel(/^username/i).fill("ada");
  await page.locator("input[type=password]").first().fill(ada.password);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
}
const space = async () => server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
/** A workspace with files and what is installed there, and a conversation in it. */
async function project(name: string, files: Record<string, string>, install?: [string, string[]]) {
  const { id: workspaceId } = await ada.call("workspaces.create", { name, kind: "scratch" });
  const isStandIn = name.startsWith("no-");
  if (!isStandIn) await ada.confirmed("workspaces.update", { id: workspaceId, commandsOn: desk.deviceId });
  const at = await space(), { workspaceManager, workspaces } = server.core.services;
  const folder = workspaceManager.rootFor(at, workspaceId).host;
  const put = async (path: string, text: string | Buffer) => { await workspaceManager.filesFor(at, workspaceId, "model").writeBytes(path, Buffer.from(text)); };
  const marker = `proof-${workspaceId}.txt`;
  for (const [path, text] of Object.entries({ ...files, [marker]: "x", ".gitignore": "node_modules\n.next\npackages\n__pycache__\n" })) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); }
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
  await ada.confirmed("conversations.update", { id, mode: "auto-run" });
  if (isStandIn) return { workspaceId, id, folder, copy: "", put, edit: async (_path: string, _from: string, _to: string) => {} };
  // The first command brings the copy. What is installed is put into the copy alone, as an installation on the runner would.
  await workspaces.for(at, at.conversation(id)).run("true", { signal: new AbortController().signal });
  const copy = desk.copyWith(marker);
  if (install) execFileSync(install[0], install[1], { cwd: copy, stdio: "inherit" });
  if (install && existsSync(join(folder, "node_modules"))) throw new Error("installed here");
  expect((await ada.call("workspaces.list", {})).find((each) => each.id === workspaceId)?.commands?.engine).toBe("runner");
  return { workspaceId, id, folder, copy, put, edit: async (path: string, from: string, to: string) => put(path, readFileSync(join(folder, path), "utf8").replace(from, to)) };
}
/** The model starts the command, and the page offers its port. */
async function starts(page: Page, id: string, command: string, port: number): Promise<FrameLocator> {
  let step = 0;
  server.model.script = () => (step++ === 0 ? { calls: [{ name: "run", args: { command, background: true } }] } : { text: "It runs." });
  await page.goto(`${origin()}/#/c/${id}`);
  await page.getByRole("textbox", { name: "Message" }).fill("start it");
  await page.keyboard.press("Enter");
  const offer = page.getByRole("button", { name: `Preview: port ${port}`, exact: true });
  await expect(offer).toBeVisible({ timeout: 60_000 }).catch(async (error: unknown) => {
    console.log("OUTPUT", JSON.stringify(await ada.call("background.output", { conversationId: id, handle: "bg1" }).catch(String)));
    throw error;
  });
  await offer.click();
  await expect(page.getByText("This page is made by a program in the workspace. Never type a password here.")).toBeVisible();
  const frame = page.locator("iframe.preview-frame");
  await expect(frame).toBeVisible({ timeout: 30_000 });
  expect(await frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  return page.frameLocator("iframe.preview-frame");
}
async function look(page: Page, id: string, begins: () => Promise<unknown>): Promise<void> {
  try { await begins(); return; } catch (error) {
    console.log(`V1 ${kind} | does not begin: ${String((error as Error).message).slice(0, 300)}`);
    console.log(`ASKED\n${asked.join("\n")}`);
    await output(id);
    for (const frame of page.frames()) if (frame.url().includes("/preview/")) console.log("BODY", (await frame.content().catch(String)).slice(0, 3000));
    await reports(page).catch(() => undefined);
    throw error;
  }
}
const path = (page: Page) => page.locator(".preview-path");
async function reports(page: Page): Promise<void> {
  const show = page.locator(".preview-reports").getByRole("button", { name: "Show" });
  if (!(await show.isVisible())) return void console.log(`V1 ${kind} | the page reported nothing`);
  await show.click();
  console.log(`V1 ${kind} | the page reported: ${JSON.stringify((await page.locator(".preview-reports li").allInnerTexts()).slice(0, 12))}`);
}
const output = async (id: string) => console.log(`OUTPUT ${kind}`, (await ada.call("background.output", { conversationId: id, handle: "bg1" })).text.slice(-3000));

const vite = (port: number, proxy = ""): Record<string, string> => ({
  "package.json": JSON.stringify({ name: "v", private: true, type: "module", scripts: { dev: "vite" } }),
  "vite.config.js": `import react from "@vitejs/plugin-react"; export default { plugins: [react()], server: { port: ${port}, strictPort: true${proxy} } };`,
  "index.html": `<!doctype html><html><head><link rel="icon" href="/logo.svg"><title>shop</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "public/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>`,
  "src/dot.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="41" height="41"><circle cx="20" cy="20" r="20"/></svg>`,
  "src/main.jsx": `import { createRoot } from "react-dom/client"; import { BrowserRouter } from "react-router"; import App from "./App.jsx"; import "./main.css"; createRoot(document.getElementById("root")).render(<BrowserRouter><App /></BrowserRouter>);`,
  "src/main.css": `body { font-family: sans-serif; color: rgb(10, 20, 30); } .hero { background: url(/logo.svg); width: 40px; height: 40px; }`,
  "src/App.jsx": `import { useState } from "react"; import { Link, Route, Routes, useNavigate, useParams } from "react-router"; import dot from "./dot.svg?no-inline";
function Product() { const { id } = useParams(); return <h2>Product {id}</h2>; }
export default function App() { const [count, setCount] = useState(0); const [said, setSaid] = useState(""); const go = useNavigate();
return <><h1>The shop</h1><img id="logo" src="/logo.svg" /><img id="dot" src={dot} /><div className="hero" /><nav><Link to="/">Home</Link> <Link to="/products/3">Third</Link></nav><button onClick={() => setCount(count + 1)}>Count {count}</button><button onClick={() => go("/products/7")}>Seventh</button>
<button onClick={async () => setSaid(await import("./late.js").then((late) => late.words))}>Late</button><button onClick={async () => setSaid(await fetch("/api/hello").then((r) => r.text()).catch(String))}>Ask</button><button onClick={async () => setSaid(await fetch("/~8000/api/direct").then((r) => r.text()).catch(String))}>Ask directly</button><button onClick={async () => setSaid(await fetch("http://localhost:8000/api/named").then((r) => r.text()).catch(String))}>Ask by name</button><output>{said}</output>
<Routes><Route path="/" element={<h2>Start</h2>} /><Route path="/products/:id" element={<Product />} /></Routes></>; }`,
  "src/late.js": `export const words = "came late";`,
});
const installVite: [string, string[]] = ["npm", ["install", "--no-audit", "--no-fund", "vite", "@vitejs/plugin-react", "react", "react-dom", "react-router"]];
const loaded = (frame: FrameLocator, id: string) => expect.poll(() => frame.locator(id).evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth)).toBeGreaterThan(0);

test("vite", async ({ page }) => {
  kind = "vite";
  await signIn(page);
  const at = await project("vite", vite(5173), installVite);
  console.log(readFileSync(join(at.folder, "package.json"), "utf8"));
  const frame = await starts(page, at.id, "npm run dev", 5173);
  await look(page, at.id, () => expect(frame.getByRole("button", { name: "Count 0" })).toBeVisible({ timeout: 40_000 }));
  await page.screenshot({ path: "shots/vite-1280.png" });
  await check("the router begins at /", () => expect(frame.getByRole("heading", { name: "Start" })).toBeVisible());
  await check("picture of public", () => loaded(frame, "#logo"));
  await check("picture that is imported", () => loaded(frame, "#dot"));
  await check("styles", async () => expect(await frame.locator("body").evaluate("getComputedStyle(document.body).color")).toBe("rgb(10, 20, 30)"));
  await check("a picture of a style", async () => expect(await frame.locator(".hero").evaluate((hero) => { const page = globalThis as unknown as { getComputedStyle: (e: unknown) => { backgroundImage: string }; performance: { getEntriesByType: (t: string) => { name: string; initiatorType: string }[] } }; return `${page.getComputedStyle(hero).backgroundImage} ${page.performance.getEntriesByType("resource").filter((each) => each.initiatorType === "css").map((each) => each.name).join(" ")}`; })).toMatch(/^url\("[^"]*\/preview\/[^"]*\/logo\.svg"\)/));
  await check("a link of the router", async () => { await frame.getByRole("link", { name: "Third" }).click(); await expect(frame.getByRole("heading", { name: "Product 3" })).toBeVisible(); await expect(path(page)).toHaveText("/products/3"); });
  await check("navigating by script", async () => { await frame.getByRole("button", { name: "Seventh" }).click(); await expect(frame.getByRole("heading", { name: "Product 7" })).toBeVisible(); });
  await check("import() later", async () => { await frame.getByRole("button", { name: "Late", exact: true }).click(); await expect(frame.getByText("came late")).toBeVisible(); });
  await frame.getByRole("button", { name: /^Count/ }).click();
  await frame.getByRole("button", { name: /^Count/ }).click();
  await at.edit("src/App.jsx", "The shop", "The new shop");
  await check("a change shows without a reload", async () => { await expect(frame.getByRole("heading", { name: "The new shop" })).toBeVisible({ timeout: 15_000 }); await expect(frame.getByRole("button", { name: "Count 2" })).toBeVisible(); });
  await at.edit("src/main.css", "rgb(10, 20, 30)", "rgb(200, 0, 0)");
  await check("a change of styles without a reload", async () => { await expect.poll(() => frame.locator("body").evaluate("getComputedStyle(document.body).color"), { timeout: 15_000 }).toBe("rgb(200, 0, 0)"); await expect(frame.getByRole("button", { name: "Count 2" })).toBeVisible(); });
  await at.edit("index.html", "<title>", "<meta name=x><title>");
  await check("a change that needs a whole reload", () => expect(frame.getByRole("button", { name: "Count 0" })).toBeVisible({ timeout: 15_000 }));
  await check("where the reload leads", () => expect(frame.getByRole("heading", { name: "Product 7" })).toBeVisible());
  await check("Reload keeps the place", async () => { await page.getByRole("button", { name: "Reload" }).click(); await expect(frame.getByRole("heading", { name: "Product 7" })).toBeVisible({ timeout: 15_000 }); });
  await check("Back", async () => { await page.locator(".preview-bar").getByRole("button", { name: "Back" }).click(); await expect(frame.getByRole("heading", { name: "Product 3" })).toBeVisible({ timeout: 15_000 }); });
  await at.edit("src/App.jsx", "<h1>The new shop</h1>", "<h1>The new shop</h2>");
  await page.waitForTimeout(3000);
  await reports(page);
  await page.screenshot({ path: "shots/vite-error-1280.png" });
  await at.edit("src/App.jsx", "<h1>The new shop</h2>", "<h1>The new shop</h1>");
  await check("goes on after a mistake is repaired", () => expect(frame.getByRole("heading", { name: "The new shop" })).toBeVisible({ timeout: 15_000 }));
  await check("Full window", async () => { await page.getByRole("button", { name: "Full window" }).click(); await expect(page.locator("iframe.preview-frame")).toBeVisible(); await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "The new shop" })).toBeVisible({ timeout: 15_000 }); });
  await output(at.id);
  expect(failed).toEqual([]);
});

test("next", async ({ page }) => {
  kind = "next";
  await signIn(page);
  const at = await project("next", {
    "package.json": JSON.stringify({ name: "n", private: true, scripts: { dev: "next dev" } }),
    "app/layout.js": `import "./main.css"; export const metadata = { title: "Next shop" }; export default function Layout({ children }) { return <html lang="en"><body>{children}</body></html>; }`,
    "app/main.css": `body { color: rgb(10, 20, 30); }`,
    "app/page.js": `import Link from "next/link"; import Image from "next/image"; import Counter from "./counter"; import logo from "./logo.png"; import { redirect } from "next/navigation";
export default function Page() { async function send(data) { "use server"; redirect("/products/" + data.get("which")); }
return <><h1>The shop</h1><Counter /><Image id="logo" alt="" src={logo} /><Link href="/products/3">Third</Link><form action={send}><input name="which" /><button>Send</button></form></>; }`,
    "app/counter.js": `"use client"; import { useState } from "react"; import { useRouter } from "next/navigation"; export default function Counter() { const [count, set] = useState(0); const [said, say] = useState(""); const router = useRouter(); return <><p>Counter one</p><button onClick={() => set(count + 1)}>Count {count}</button><button onClick={() => router.push("/products/7")}>Seventh</button><button onClick={async () => say(await fetch("/api/hello").then((r) => r.text()).catch(String))}>Ask</button><output>{said}</output></>; }`,
    "app/products/[id]/page.js": `import Link from "next/link"; export default async function Product({ params }) { const { id } = await params; return <><h2>Product {id}</h2><Link href="/">Home</Link></>; }`,
    "app/api/hello/route.js": `export function GET() { return new Response("hello from next"); }`,
  }, ["npm", ["install", "--no-audit", "--no-fund", "next", "react", "react-dom"]]);
  await at.put("app/logo.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  console.log(readFileSync(join(at.folder, "package.json"), "utf8"));
  const frame = await starts(page, at.id, "NEXT_TELEMETRY_DISABLED=1 npm run dev", 3000);
  console.log("RUNTIME", execFileSync("sh", ["-c", "grep -rhoE '.{120}(currentScript|getAttribute\\(.src.\\)|CHUNK_URLS).{160}' .next/dev/static/chunks | sort -u | head -20 || true"], { cwd: at.copy, encoding: "utf8" }));
  await look(page, at.id, () => expect(async () => { await frame.getByRole("button", { name: /^Count/ }).click({ timeout: 2000 }); await expect(frame.getByRole("button", { name: /^Count [1-9]/ })).toBeVisible({ timeout: 1000 }); }).toPass({ timeout: 60_000 }));
  await page.screenshot({ path: "shots/next-1280.png" });
  await check("styles", async () => expect(await frame.locator("body").evaluate("getComputedStyle(document.body).color")).toBe("rgb(10, 20, 30)"));
  await check("next/image", () => loaded(frame, "#logo"));
  await check("a route of the API", async () => { await frame.getByRole("button", { name: "Ask" }).click(); await expect(frame.getByText("hello from next")).toBeVisible({ timeout: 30_000 }); });
  await at.edit("app/counter.js", "Counter one", "Counter two");
  await check("a change shows without a reload", async () => { await expect(frame.getByText("Counter two")).toBeVisible({ timeout: 20_000 }); await expect(frame.getByRole("button", { name: /^Count [1-9]/ })).toBeVisible(); });
  await at.edit("app/page.js", "The shop", "The new shop");
  await check("a change of a server component", async () => { await expect(frame.getByRole("heading", { name: "The new shop" })).toBeVisible({ timeout: 20_000 }); await expect(frame.getByRole("button", { name: /^Count [1-9]/ })).toBeVisible(); });
  await check("next/link", async () => { await frame.getByRole("link", { name: "Third" }).click(); await expect(frame.getByRole("heading", { name: "Product 3" })).toBeVisible({ timeout: 30_000 }); await expect(path(page)).toHaveText("/products/3"); });
  await check("the link home", async () => { await frame.getByRole("link", { name: "Home" }).click(); await expect(frame.getByRole("heading", { name: "The new shop" })).toBeVisible({ timeout: 30_000 }); });
  await check("router.push", async () => { await frame.getByRole("button", { name: "Seventh" }).click(); await expect(frame.getByRole("heading", { name: "Product 7" })).toBeVisible({ timeout: 30_000 }); });
  await check("a form with a server action and a redirect", async () => { await frame.getByRole("link", { name: "Home" }).click(); await frame.locator("input[name=which]").fill("12"); await frame.getByRole("button", { name: "Send" }).click(); await expect(frame.getByRole("heading", { name: "Product 12" })).toBeVisible({ timeout: 30_000 }); });
  await reports(page);
  await page.screenshot({ path: "shots/next-end-1280.png" });
  await output(at.id);
  expect(failed).toEqual([]);
});

test("flask", async ({ page }) => {
  kind = "flask";
  await signIn(page);
  const at = await project("flask", {
    "app.py": `from flask import Flask, flash, redirect, render_template, request, session, url_for
app = Flask(__name__)
app.secret_key = "x"
@app.get("/")
def start(): return render_template("start.html", name=session.get("name"))
@app.post("/names")
def names():
    session["name"] = request.form["name"]
    flash("Saved it")
    return redirect(url_for("hello"))
@app.get("/hello")
def hello(): return render_template("hello.html", name=session.get("name", "nobody"))
@app.get("/slash/")
def slash(): return "with a slash"
`,
    "templates/start.html": `<!doctype html><link rel="stylesheet" href="{{ url_for('static', filename='main.css') }}"><h1>The form</h1><p>Known: {{ name }}</p><form action="{{ url_for('names') }}" method="post"><input name="name"><button>Save</button></form><a href="/slash">Slash</a>`,
    "templates/hello.html": `<!doctype html><h1>Hello {{ name }}</h1>{% for each in get_flashed_messages() %}<p>{{ each }}</p>{% endfor %}<a href="{{ url_for('start') }}">Start</a>`,
    "static/main.css": "h1 { color: rgb(1, 2, 3); }",
  }, ["python3", ["-m", "pip", "install", "--quiet", "--target", "packages", "flask"]]);
  const frame = await starts(page, at.id, "PYTHONPATH=packages python3 -m flask run --debug", 5000);
  await check("shows the page", () => expect(frame.getByRole("heading", { name: "The form" })).toBeVisible({ timeout: 30_000 }));
  await page.screenshot({ path: "shots/flask-1280.png" });
  await check("styles", async () => expect(await frame.locator("h1").evaluate("getComputedStyle(document.querySelector('h1')).color")).toBe("rgb(1, 2, 3)"));
  await check("a form, a redirect and a session", async () => { await frame.locator("input[name=name]").fill("Zoe"); await frame.getByRole("button", { name: "Save" }).click(); await expect(frame.getByRole("heading", { name: "Hello Zoe" })).toBeVisible(); await expect(frame.getByText("Saved it")).toBeVisible(); await expect(path(page)).toHaveText("/hello"); });
  await check("a link, and the session stays", async () => { await frame.getByRole("link", { name: "Start" }).click(); await expect(frame.getByText("Known: Zoe")).toBeVisible(); });
  await check("a redirect to a slash", async () => { await frame.getByRole("link", { name: "Slash" }).click(); await expect(frame.getByText("with a slash")).toBeVisible(); await expect(path(page)).toHaveText("/slash/"); });
  await check("Back", async () => { await page.locator(".preview-bar").getByRole("button", { name: "Back" }).click(); await expect(frame.getByText("Known: Zoe")).toBeVisible(); });
  await at.edit("templates/start.html", "The form", "The new form"); await page.waitForTimeout(1500);
  await check("a change shows after Reload", async () => { await page.getByRole("button", { name: "Reload" }).click(); await expect(frame.getByRole("heading", { name: "The new form" })).toBeVisible(); });
  await at.edit("app.py", '"with a slash"', '"another slash"');
  await page.waitForTimeout(5000);
  await check("goes on after the server began anew", async () => { await frame.getByRole("link", { name: "Slash" }).click(); await expect(frame.getByText("another slash")).toBeVisible({ timeout: 15_000 }); });
  await reports(page);

  // Its end, at both widths.
  await page.locator(".work-strip summary").click();
  await page.screenshot({ path: "shots/strip-1280.png" });
  await page.locator(".work-strip").getByRole("button", { name: /^Preview a port of/ }).click();
  await check("refuses port 80", async () => { await page.getByLabel("Port", { exact: true }).fill("80"); await page.keyboard.press("Enter"); await expect(page.getByText("Use a port from 1024 to 65535.")).toBeVisible(); });
  await page.screenshot({ path: "shots/port-1280.png" });
  await check("the server's own refusal is shown in the dialog", async () => { await page.getByLabel("Port", { exact: true }).fill("3128"); await page.keyboard.press("Enter"); await expect(page.locator("dialog").getByText("Port 3128 cannot be previewed.")).toBeVisible(); });
  await check("waits for a port that nothing answers on", async () => { await page.getByLabel("Port", { exact: true }).fill("8123"); await page.keyboard.press("Enter"); await expect(page.locator(".preview").getByText("Nothing answers on port 8123 yet.")).toBeVisible({ timeout: 15_000 }); await expect(page.getByText("This page is made by a program in the workspace. Never type a password here.")).toBeVisible(); });
  await page.screenshot({ path: "shots/waiting-1280.png" });
  await output(at.id);
  expect(failed).toEqual([]);
});

test("two servers", async ({ page }) => {
  kind = "two";
  await signIn(page);
  const at = await project("two", { ...vite(5174, `, proxy: { "/api": "http://127.0.0.1:8000" }`), "api.py": `import http.server
class Api(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<h1>api says " + self.path.encode() + b"</h1><a href='/next'>Next</a>"
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
http.server.ThreadingHTTPServer(("127.0.0.1", 8000), Api).serve_forever()
` }, installVite);
  const frame = await starts(page, at.id, "python3 api.py & npm run dev", 5174);
  await look(page, at.id, () => expect(frame.getByRole("button", { name: "Count 0" })).toBeVisible({ timeout: 40_000 }));
  await check("both ports are offered", () => expect(page.getByRole("button", { name: "Preview: port 8000", exact: true })).toBeVisible({ timeout: 40_000 }));
  await page.screenshot({ path: "shots/two-1280.png" });
  await check("through the proxy of the first server", async () => { await frame.getByRole("button", { name: "Ask", exact: true }).click(); await expect(frame.getByText("api says /api/hello")).toBeVisible(); });
  await check("the other port by /~8000", async () => { await frame.getByRole("button", { name: "Ask directly" }).click(); await expect(frame.getByText("api says /api/direct")).toBeVisible(); });
  await check("the other port by http://localhost:8000 is refused, as the guide says", async () => { await frame.getByRole("button", { name: "Ask by name" }).click(); await page.waitForTimeout(3000); await expect(frame.getByText("api says /api/named")).toBeHidden(); });
  await check("the second one in a preview of its own", async () => { await page.getByRole("button", { name: "Preview: port 8000", exact: true }).click(); const own = page.frameLocator("iframe.preview-frame"); await expect(own.getByRole("heading", { name: "api says /" })).toBeVisible({ timeout: 15_000 }); await own.getByRole("link", { name: "Next" }).click(); await expect(own.getByRole("heading", { name: "api says /next" })).toBeVisible(); });

  // A second command, in another sandbox, with the port of its own.
  let step = 0;
  server.model.script = () => (step++ === 0 ? { calls: [{ name: "run", args: { command: "mkdir -p other && cd other && echo '<h1>another</h1>' > index.html && python3 -u -m http.server 8090", background: true } }] } : { text: "It runs too." });
  await page.getByRole("textbox", { name: "Message" }).fill("another");
  await page.keyboard.press("Enter");
  await check("a second command", async () => { await page.getByRole("button", { name: "Preview: port 8090", exact: true }).click({ timeout: 40_000 }); await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "another" })).toBeVisible({ timeout: 15_000 }); });
  await check("its end shows its last lines", async () => {
    server.core.services.workspaces.opened(at.id)?.stopBackground("bg2", "person").catch(() => undefined);
    await expect(page.locator(".preview-over").getByText("The program has stopped.")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".preview-over pre")).toContainText("GET / HTTP");
    await expect(page.getByRole("button", { name: "Preview: port 8090", exact: true })).toBeHidden();
  });
  await page.screenshot({ path: "shots/stopped-1280.png" });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForTimeout(800); await page.screenshot({ path: "shots/stopped-390.png" });
  await page.getByRole("button", { name: "Close panel" }).or(page.locator(".panel-head button").last()).first().click();
  await page.waitForTimeout(500);
  await page.locator(".work-strip summary").click();
  await page.waitForTimeout(800); await page.screenshot({ path: "shots/strip-390.png" });
  await check("on a phone", async () => { await page.getByRole("button", { name: "Preview: port 5174", exact: true }).click(); await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "The shop" })).toBeVisible({ timeout: 20_000 }); await expect(page.getByText("Never type a password here.")).toBeVisible(); expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true); });
  await page.waitForTimeout(800); await page.screenshot({ path: "shots/two-390.png" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(800); await page.screenshot({ path: "shots/two-390-dark.png" });
  expect(failed).toEqual([]);
});

test("a terminal", async ({ page }) => {
  kind = "terminal";
  await signIn(page);
  const at = await project("term", { "index.html": "<h1>from a terminal</h1>" });
  await page.goto(`${origin()}/#/terminal/${at.workspaceId}`);
  await page.getByRole("button", { name: "New terminal" }).click();
  await expect(page.locator(".terminal-place .xterm")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  const type = async (line: string) => { await page.locator(".terminal-place").click(); await page.keyboard.type(line); await page.keyboard.press("Enter"); };
  await type("python3 -u -c \"import time; time.sleep(3)\"; echo http://localhost:8070; python3 -u -m http.server 8070");
  const offer = page.locator(".terminals").getByRole("button", { name: "Preview: port 8070", exact: true });
  await check("a port of a terminal stands above it", () => expect(offer).toBeVisible({ timeout: 45_000 }));
  await page.screenshot({ path: "shots/terminal-1280.png" });
  await check("shows it on a page of its own", async () => { await offer.click(); await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "from a terminal" })).toBeVisible({ timeout: 15_000 }); });
  await page.screenshot({ path: "shots/alone-1280.png" });
  // The program ends and begins anew, and the terminal goes on.
  const terminal = (await ada.call("terminals.list", { workspaceId: at.workspaceId }))[0]?.id ?? "";
  await ada.call("terminals.input", { id: terminal, text: "\u0003" });
  await page.waitForTimeout(1500);
  await check("waits while the program is away", async () => { await page.getByRole("button", { name: "Reload" }).click(); await expect(page.locator(".item-note").getByText("Nothing answers on port 8070 yet.")).toBeVisible({ timeout: 15_000 }); });
  await page.screenshot({ path: "shots/away-1280.png" });
  await at.put("index.html", "<h1>begun anew</h1>");
  await ada.call("terminals.input", { id: terminal, text: "python3 -u -m http.server 8070\r" });
  await check("is loaded anew when it answers again", async () => { await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "begun anew" })).toBeVisible({ timeout: 20_000 }); await expect(page.locator(".item-note")).toBeHidden(); });
  await check("Stop, and open it again", async () => { await page.locator(".preview-bar").getByRole("button", { name: "Stop" }).click(); await page.getByRole("button", { name: "Open it again" }).click(); await expect(page.frameLocator("iframe.preview-frame").getByRole("heading", { name: "begun anew" })).toBeVisible({ timeout: 15_000 }); });
  await check("ends with the terminal", async () => { await ada.call("terminals.close", { id: terminal }); await expect(page.getByText("The program has stopped.")).toBeVisible({ timeout: 15_000 }); });
  expect(failed).toEqual([]);
});

for (const engine of ["built-in", "none"] as const) test(`a server where programs run elsewhere or nowhere: ${engine}`, async ({ page }) => {
  kind = engine;
  await signIn(page);
  const at = await project(`no-${engine}`, {});
  const status = { engine, reason: "", background: false, network: false, device: null };
  const { services } = server.core;
  const never = () => { throw new Error("nothing runs"); };
  for (const name of ["runner", "sandbox", "built-in"] as const) enginesOf(services).set(name, { status: () => (engine === "none" || name === engine ? status : { ...status, engine: "none" }), open: never });
  {
    await page.goto(`${origin()}/#/workspaces/${at.workspaceId}`);
    await page.reload();
    const why = "This needs a computer that can run programs. Add a runner in Settings, under Computers.";
    await check("the workspace's page", async () => { const button = page.getByRole("button", { name: "Preview a program" }); await expect(button).toHaveAttribute("aria-disabled", "true"); await expect(button).toHaveAttribute("title", why); });
    await page.screenshot({ path: `shots/${engine}-workspace-1280.png` });
    await page.goto(`${origin()}/#/terminal/${at.workspaceId}`);
    await check("beside the terminal", async () => { const button = page.getByRole("button", { name: "Preview a port" }); await expect(button).toHaveAttribute("aria-disabled", "true"); await expect(button).toHaveAttribute("title", why); });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(800); await page.screenshot({ path: `shots/${engine}-terminal-390.png` });
  }
  expect(failed).toEqual([]);
});
