/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. Pictures of the screens for choosing a runner, with a real one that is there and then away. */
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import { addRunner, end, host, invite, isOnline, must, note, processes, run, say, send, startServer, until, waits, workspace } from "./lib.ts";
mkdirSync("/tmp/screens", { recursive: true });
const ada = await startServer();
const desk = await addRunner(ada); await ada.confirmed("devices.update", { id: desk.id, name: "study-pc" });
const w = await workspace(ada, null, { "package.json": "{}\n" }), empty = await workspace(ada, desk.id);
await run(ada, w.conversation, "ls"); await ada.call("workspaces.update", { id: w.id, commandsOn: desk.id }); await run(ada, w.conversation, "npm --version");
const program = { type: "program", command: "uvx", args: ["mcp-server-time"], environment: {}, secretEnvironment: ["TOKEN"] };
const { id: mcp } = await ada.confirmed("connectors.save", { name: "Time", scope: "personal", transport: program, values: { TOKEN: "x" } } as any) as any;
await ada.confirmed("connectors.enable", { id: mcp, enabled: true });
const browser = await chromium.launch(); const problems: string[] = [];
const [name = "", value = ""] = ada.cookie.split(/=(.*)/s);
type Look = { width: number; scheme: "light" | "dark" };
const looks: Look[] = [1280, 390].flatMap((width) => (["light", "dark"] as const).map((scheme) => ({ width, scheme })));
async function shoot(what: string, address: string, work: (page: Page) => Promise<unknown> = async () => {}, only = looks): Promise<void> {
  await Promise.all(only.map(async ({ width, scheme }) => {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: scheme, serviceWorkers: "block", ...(width === 390 && { hasTouch: true, isMobile: true }) });
    await context.addCookies([{ name, value, url: `http://${host}:8080` }]);
    const page = await context.newPage(); page.setDefaultTimeout(15_000);
    page.on("pageerror", (e) => problems.push(`${what}: ${e.message}`));
    try {
      await page.goto(`http://${host}:8080/${address}`); await page.waitForTimeout(1500); await work(page); await page.waitForTimeout(500);
      const wide = await page.evaluate("[document.documentElement.scrollWidth, innerWidth]") as number[]; if ((wide[0] as number) > (wide[1] as number)) problems.push(`${what} ${width}: ${wide}`);
    } catch (e) { problems.push(`${what} ${width} ${scheme}: ${String(e).slice(0, 600)}`); }
    await page.screenshot({ path: `/tmp/screens/${what}-${width}-${scheme}.png` });
    await context.close();
  }));
}
const place = (page: Page) => page.getByRole("combobox", { name: "Where commands run" });
const seePlace = async (page: Page) => { await place(page).scrollIntoViewIfNeeded(); };
const choose = (to: string) => async (page: Page) => { await seePlace(page); await place(page).selectOption(to); await page.getByRole("dialog").waitFor(); };
const runsOn = async (page: Page) => { await page.getByRole("heading", { name: "Where it runs" }).scrollIntoViewIfNeeded(); };
const openRunsOn = async (page: Page) => { await runsOn(page); await page.getByRole("button", { name: /^(Where it runs|Choose a computer)/ }).last().click(); };
// Adding a program with the runner chosen while adding, through the page itself.
const fillIn = async (p: Page) => { await p.getByRole("button", { name: "Add an MCP server" }).first().click(); const d = p.getByRole("dialog"); await d.getByRole("button", { name: "Program", exact: true }).click(); await d.getByLabel("Name", { exact: true }).fill("Everything"); await d.getByLabel("Command", { exact: true }).fill("npx"); await d.getByLabel("Arguments", { exact: true }).fill("-y\n@modelcontextprotocol/server-everything"); await d.getByRole("button", { name: "Choose a computer" }).scrollIntoViewIfNeeded(); };
const pick = async (p: Page) => { await fillIn(p); await p.getByRole("button", { name: "Choose a computer" }).click(); await p.getByRole("menuitemradio", { name: desk0 }).or(p.getByRole("menuitem", { name: desk0 })).first().click(); await p.getByRole("button", { name: `Where it runs: ${desk0}` }).scrollIntoViewIfNeeded(); };
const desk0 = "study-pc", first = looks.slice(0, 1);
await shoot("01-workspace-runner", `#/workspaces/${w.id}`, seePlace);
await shoot("02-workspace-back", `#/workspaces/${w.id}`, choose(""));
await shoot("03-workspace-clear", `#/workspaces/${w.id}`, async (p) => { await seePlace(p); await p.getByRole("button", { name: /^Clear the copy on/ }).click(); });
await shoot("21-add-program", "#/mcp", fillIn); await shoot("22-add-chosen", "#/mcp", pick);
await shoot("23-added", "#/mcp", async (p) => { await pick(p); await p.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click(); await p.locator("dialog input[type=password]").last().fill(ada.password); await p.keyboard.press("Enter"); await p.getByText("Everything is saved.").first().waitFor(); }, first);
const everything = async () => ((await ada.call("connectors.list", {})) as any[]).find((e) => e.name === "Everything");
{ const added = await until("saved with its place", async () => { const e = await everything(); return e?.runsOn === desk.id ? e : undefined; }, 10_000, everything); note("saved as", [added.state, added.enabled, added.consent]); }
await shoot("24-added-page", `#/mcp/${(await everything()).id}`, runsOn);
if (!(await everything()).enabled) await ada.confirmed("connectors.enable", { id: (await everything()).id, enabled: true });
say((await everything()).state === "needs-consent" && (await everything()).consent.startsWith("It runs on study-pc.") && processes().length === 0, "one added with the runner chosen while adding asks for agreement, and nothing runs yet", await everything());
await shoot("25-agree", `#/mcp/${(await everything()).id}`, async (p) => { await p.getByRole("button", { name: /Review and agree/ }).first().click(); await p.getByRole("dialog").getByRole("button", { name: "Agree and start" }).click(); await p.waitForTimeout(1500); const password = p.locator("dialog input[type=password]"); if (await password.count()) { await password.last().fill(ada.password); await p.keyboard.press("Enter"); } }, first);
await until("ready", async () => (await everything()).state === "ready", 120_000, everything); note("it runs on the runner as", processes()); say(processes().some((e) => /mcp-server-everything/.test(e)) && !/install/.test(must("docker top newharness -eo pid,args")), "after the agreement it runs on the runner, and not on the server", processes());
await shoot("26-added-ready", `#/mcp/${(await everything()).id}`, runsOn);
await ada.call("workspaces.update", { id: empty.id, commandsOn: null });
await shoot("04-workspace-move", `#/workspaces/${empty.id}`, choose(desk.id)); await ada.call("workspaces.update", { id: empty.id, commandsOn: desk.id });
await shoot("05-conversation", `#/c/${w.conversation}`);
await shoot("06-mcp-server", `#/mcp/${mcp}`, runsOn); await shoot("07-mcp-menu", `#/mcp/${mcp}`, openRunsOn);
await ada.call("connectors.runOn", { id: mcp, device: desk.id });
await shoot("08-mcp-consent", `#/mcp/${mcp}`, runsOn);
await shoot("08b-mcp-review", `#/mcp/${mcp}`, async (p) => { await p.getByRole("button", { name: /Review and agree/ }).first().click(); });
await ada.confirmed("connectors.consent", { id: mcp, consent: ((await ada.call("connectors.list", {})) as any[]).find((e) => e.id === mcp).consent } as any);
await until("ready", async () => ((await ada.call("connectors.list", {})) as any[]).find((e) => e.id === mcp).state === "ready", 120_000); await shoot("09-mcp-on-runner", `#/mcp/${mcp}`, runsOn);
await shoot("10-computers", "#/settings/computers");
await shoot("11-add", "#/settings/computers", async (p) => { await p.getByRole("button", { name: "Add a runner" }).click(); await p.locator("dialog input[type=password]").fill(ada.password); await p.keyboard.press("Enter"); await p.getByText("Copy the command").or(p.getByRole("button", { name: "Copy the command" })).first().waitFor(); });
must("docker stop newharness-runner"); await isOnline(ada, false);
await shoot("12-computers-away", "#/settings/computers"); await shoot("13-mcp-away", `#/mcp/${mcp}`, runsOn); await shoot("13b-mcp-away-menu", `#/mcp/${mcp}`, openRunsOn);
await shoot("14-workspace-away", `#/workspaces/${empty.id}`, seePlace); await shoot("14b-workspace-away-back", `#/workspaces/${empty.id}`, choose(""));
await send(ada, w.conversation, "run", { command: "npm install --no-audit --no-fund && npm run build && node scripts/check-everything.js --with-a-long-option=and-a-long-value-that-does-not-break-anywhere-at-all" }); await waits(ada, w.conversation);
await shoot("15-waiting", `#/c/${w.conversation}`);
await ada.confirmed("devices.update", { id: desk.id, name: "Workstation-in-the-study-upstairs-with-a-name-of-sixty-lette" });
const narrow = looks.filter((l) => l.scheme === "light");
await shoot("16-long-waiting", `#/c/${w.conversation}`, undefined, narrow); await shoot("17-long-workspace", `#/workspaces/${w.id}`, seePlace, narrow); await shoot("18-long-mcp", `#/mcp/${mcp}`, openRunsOn, narrow); await shoot("19-long-computers", "#/settings/computers", undefined, narrow);
await shoot("20-long-clear", `#/workspaces/${empty.id}`, async (p) => { await seePlace(p); await p.getByRole("button", { name: /^Clear the copy on/ }).click(); }, narrow);
void invite; await browser.close(); note("problems:", problems); say(problems.length === 0, "all pictures were taken, and nothing is wider than the window", problems.join("\n")); end(0);
