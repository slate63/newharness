/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. MCP servers from npm and PyPI on a runner, what an administrator keeps to the server, and accounts that go. */
import { addRunner, copies, devices, end, invite, isOnline, must, note, onRunner, processes, result, run, say, send, startServer, until, workspace, type TestClient } from "./lib.ts";
const ada = await startServer();
const desk = await addRunner(ada);
await ada.confirmed("devices.update", { id: desk.id, shared: true });
const [bob, carol] = [await invite(ada, "bob"), await invite(ada, "carol")];
const see = async (c: TestClient, id: string) => (await c.call("connectors.list", {}) as any[]).find((e) => e.id === id);
const ready = async (c: TestClient, id: string) => { const states = new Set<string>(); const from = Date.now(); const got = await until("ready", async () => { const e = await see(c, id); states.add(e?.state); if (e?.state === "failed") say(false, "it starts", e); return e?.state === "ready" ? e : undefined; }, 240_000, () => see(c, id)); note(`${got.name}: ${[...states].join(", ")}, ${got.tools.length} tools, ${Date.now() - from} ms`); return got; };
const npx = { type: "program", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], environment: {}, secretEnvironment: [] };
const uvx = { type: "program", command: "uvx", args: ["mcp-server-time", "--local-timezone", "Europe/Warsaw"], environment: {}, secretEnvironment: [] };
const add = async (c: TestClient, name: string, transport: object) => { const { id } = await c.confirmed("connectors.save", { name, scope: "personal", transport } as any) as any; await c.confirmed("connectors.enable", { id, enabled: true }); await c.call("connectors.runOn", { id, device: desk.id }); const e = await see(c, id); say(e.consent.startsWith(`It runs on ${desk.name}. Its keys are sent there.`) && e.state === "needs-consent", `${name}: the place is part of what is agreed to`, e); await c.confirmed("connectors.consent", { id, consent: e.consent } as any); return id as string; };

const npm = await add(ada, "Everything", npx), pypi = await add(ada, "Time", uvx);
await Promise.all([ready(ada, npm), ready(ada, pypi)]);
const w = await workspace(ada, desk.id);
const use = async (c: TestClient, conversation: string, name: string, args: object) => { await send(c, conversation, "call_tool", { name, arguments: args }); return result(c, conversation); };
let r = await use(ada, w.conversation, "everything.echo", { message: "hello quokka" }); say(/hello quokka/.test(r.text), "the one from npm answers the model", r);
r = await use(ada, w.conversation, "time.get_current_time", { timezone: "Europe/Warsaw" }); say(/Europe\/Warsaw/.test(r.text) && /datetime/.test(r.text), "the one from PyPI answers the model", r); note("", r.text);
note("they run there as:", processes()); say(!/install/.test(must("docker top newharness -eo pid,args")), "and no program of theirs runs on the server");
const packages = await until("the log", async () => { const l = (await ada.call("privacy.log", {}) as any[]).filter((e) => e.purpose === "package"); return ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"].every((h) => l.some((e) => e.host === h)) ? l : undefined; }, 20_000, () => ada.call("privacy.log", {})); say(packages.every((e: any) => e.reason.startsWith(`on ${desk.name}`)), "only the runner fetched packages, and only from the registries", [...new Set(packages.map((e: any) => `${e.host} ${e.reason}`))]);
must("docker restart newharness-runner"); await isOnline(ada, true, desk.id); await until("it starts again", async () => (await see(ada, pypi)).state === "ready" && (await see(ada, npm)).state === "ready", 90_000, () => see(ada, pypi)); r = await use(ada, w.conversation, "time.get_current_time", { timezone: "UTC" }); say(/UTC/.test(r.text), "after a restart of the runner both start again without being installed anew", r);

// A key of the administrator.
const { id: ours } = await ada.confirmed("connectors.save", { name: "Ours", scope: "shared", sharedCredential: true, transport: { ...npx, secretEnvironment: ["API_KEY"] }, values: { API_KEY: "administrators-key" } } as any) as any;
for (const c of [ada, bob]) await c.confirmed("connectors.enable", { id: ours, enabled: true });
let why = ""; try { await bob.call("connectors.runOn", { id: ours, device: desk.id }); } catch (e) { why = (e as Error).message; } say(why === "This MCP server uses a key of the administrator, which stays on the server." && (await see(bob, ours)).runsOn === "server", "a member cannot move one that uses the administrator's key", why);
await ada.call("connectors.runOn", { id: ours, device: desk.id }); await ada.confirmed("connectors.consent", { id: ours, consent: (await see(ada, ours)).consent } as any); await ready(ada, ours); say((await see(bob, ours)).runsOn === "server", "the administrator can, and only for themselves");
await ada.confirmed("connectors.delete", { id: ours });

await run(ada, w.conversation, "true"); // Accounts with programs and copies there. Carol's goes while the runner is away.
await until("Ada's three folders", () => copies() === 3, 20_000, copies);
for (const c of [bob, carol]) { const id = await add(c, "Time", uvx); await ready(c, id); const mine = await workspace(c, desk.id); r = await run(c, mine.conversation, "echo secret > mine.txt; npm --version"); say(r.ok && r.detail.on === desk.name, "a member's command and program run there", r); }
say(copies() === 7, "seven folders lie there", copies()); const idOf = async (c: TestClient) => (await c.call("server.info", {}) as any).user.id as string; const carolId = await idOf(carol); await idOf(bob);
const programs = () => Number(onRunner("ps ax -o args 2>/dev/null | grep -c \"[/]install/bin/mcp-server-time\"")); note("processes:", [programs(), processes()]);
await bob.confirmed("account.deleteEverything", { username: "bob" }).catch((e: Error) => { if (e.message !== "closed") throw e; }); await until("five folders", () => copies() === 5, 40_000, copies); say(true, "when Bob deletes the account, the copy and the program's folder go");
say(!/bob/.test(JSON.stringify(await ada.call("users.list", {}))), "and the account is gone");
must("docker stop newharness-runner"); await isOnline(ada, false, desk.id); await ada.confirmed("users.delete", { id: carolId, username: "carol" }); say(true, "Carol's account is deleted while the runner is away");
must("docker start newharness-runner"); await isOnline(ada, true, desk.id); await until("three folders", () => copies() === 3, 40_000, copies); say(true, "once it is back, all of Carol's goes too, and Ada's stays");
say(onRunner("grep -rl secret /data/runner/servers/*/copies 2>/dev/null | grep mine.txt; true") === "", "no file of theirs is left"); await until("Ada's", async () => (await see(ada, pypi)).state === "ready", 60_000, () => see(ada, pypi)); r = await use(ada, w.conversation, "time.get_current_time", { timezone: "UTC" }); say(/UTC/.test(r.text), "and Ada's program still answers", r); say((await devices(ada)).length === 1, "with the runner still there");
end(0);
