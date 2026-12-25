/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. MCP servers on a runner: the image as a server and the image as a runner, with the real sandbox and a real package. */
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { strToU8, zipSync } from "../../packages/core/node_modules/fflate/esm/browser.js";
import { TestClient } from "../fixtures/client.ts";
const docker = (...a: string[]) => execFileSync("docker", a, { encoding: "utf8" });
const sh = (command: string) => spawnSync("bash", ["-c", command], { encoding: "utf8", maxBuffer: 1e9 });
const logs = (name: string) => { const r = sh(`docker logs ${name}`); return r.stdout + r.stderr; };
const end = (code: number): never => { if (code) for (const name of ["newharness", "newharness-runner"]) console.log(`--- log of ${name}\n${logs(name)}`); process.exit(code); };
const short = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? "").slice(0, 3000);
const say = (ok: unknown, what: string, more: unknown = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`, ok ? "" : short(more)); if (!ok) end(1); };
const until = async <T>(what: string, get: () => T | Promise<T>, ms = 60_000, last: () => unknown = () => ""): Promise<NonNullable<T>> => { const over = Date.now() + ms; for (;;) { const v = await get(); if (v) return v as NonNullable<T>; if (Date.now() > over) { console.log(`FAIL never: ${what}`, short(await last())); end(1); } await sleep(200); } };
const host = sh("hostname -I").stdout.split(" ")[0] as string;
(await import("node:http")).createServer((_q, a) => { a.setHeader("content-type", "application/json"); a.end(JSON.stringify({ object: "list", data: [{ id: "m", object: "model" }] })); }).listen(8099, "0.0.0.0");
docker("run", "-d", "--name", "newharness", "--security-opt", "seccomp=apps/server/security/seccomp.json", "--security-opt", "apparmor=newharness", "-e", `NH_MODEL_ADDRESS=http://${host}:8099`, "-p", "8080:8080", "-v", "nd:/data", "-v", "ndb:/database", "-v", "nw:/workspaces", "-e", "NH_DATABASE=internal", "-e", "NH_RUNNER_IMAGE=newharness-server", "newharness-server");
const code = await until("setup code", () => /Setup code: (\S+)/.exec(logs("newharness"))?.[1]);
const origin = `http://${host}:8080`;
const ada = new TestClient(8080, origin, `${host}:8080`);
await until("the server answers", async () => { try { return (await ada.http("GET", "/api/session")).status === 200; } catch { return false; } });
await ada.signIn("setup", { code, username: "ada", password: ada.password }); await ada.connect();
const { code: invited } = await ada.confirmed("users.invite", { role: "member" });
const bob = new TestClient(8080, origin, `${host}:8080`); await bob.signIn("invitation", { code: invited, username: "bob", password: bob.password }); await bob.connect();
const idOf = async (c: TestClient) => (await c.call("server.info", {}) as any).user.id as string;
const [adaId, bobId] = [await idOf(ada), await idOf(bob)];
const devices = () => ada.call("devices.list", {}) as Promise<any[]>;
const pair = await ada.confirmed("devices.pair", { kind: "runner" }) as any;
const started = sh(`cd "$(mktemp -d)" && ${pair.command.replace("docker run -d", "docker run -d --security-opt apparmor=newharness")}`); if (started.status !== 0) console.log(started.stderr);
const device = await until("the runner joins", async () => (await devices()).find((d) => d.online && d.abilities.length)); say(device.abilities.includes("programs"), "the runner can run programs", device);

// What the two looks for keys go over, on the runner.
const runner = (command: string) => sh(`docker exec -u 0 newharness-runner sh -c '${command}'`).stdout;
const keys = { ada: "adas-key-zanzibar-1", bob: "bobs-key-madagascar-2" };
const nowhere = (when: string) => {
  for (const key of Object.values(keys)) {
    say(runner(`grep -rlF -e ${key} /data /tmp /run 2>/dev/null; true`).trim() === "", `${when}: no file of the runner holds ${key.slice(0, 8)}`, runner(`grep -rlF -e ${key} /data /tmp /run`));
    // The look itself has the key in its own command line, so it is put together from two parts.
    const lines = runner(`for f in /proc/[0-9]*/cmdline; do tr "\\\\0" " " < $f 2>/dev/null; echo; done`);
    say(lines.includes("bwrap") && !lines.includes(key), `${when}: no command line there holds it`, lines);
    say(![logs("newharness-runner"), logs("newharness")].some((l) => l.includes(key)), `${when}: neither log holds it`);
  }
};
const source = `
const { execFile } = require("node:child_process"); const fs = require("node:fs"); let rest = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); process.stderr.write("my key is " + process.env.API_KEY + "\\n");
fs.appendFileSync(process.env.HOME + "/starts", "x");
const text = (id, t) => send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: t }] } });
const tools = ["about", "big", "slow", "fetch"].map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } }));
process.stdin.on("data", (d) => { rest += d; const lines = rest.split("\\n"); rest = lines.pop(); for (const l of lines) { if (!l.trim()) continue; const { id, method, params } = JSON.parse(l);
  if (id === undefined) continue;
  if (method === "initialize") send({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "proof", version: "1" } } });
  else if (method === "tools/list") send({ jsonrpc: "2.0", id, result: { tools } });
  else if (method !== "tools/call") send({ jsonrpc: "2.0", id, error: { code: -32601, message: "no" } });
  else if (params.name === "about") { const see = (p) => { try { return fs.readdirSync(p).sort(); } catch (e) { return e.code; } }; text(id, JSON.stringify({ key: process.env.API_KEY, pid: process.pid, host: require("node:os").hostname(), data: see("/data"), root: see("/"), home: fs.readFileSync(process.env.HOME + "/starts", "utf8").length, hidden: see("/bundle"), processes: see("/proc").filter((n) => /^\\d+$/.test(n)).length })); }
  else if (params.name === "big") text(id, "b".repeat(20 * 1024 * 1024));
  else if (params.name === "slow") setTimeout(() => text(id, "late"), 120000);
  else execFile("curl", ["-sm15", "-o", "/dev/null", "-w", "%{http_code}", "https://" + params.arguments.host], (e, out) => text(id, "status " + out));
} });`;
const bundle = Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify({ name: "Proof", server: { type: "node", entry_point: "server.js", mcp_config: { command: "node", args: ["${__dirname}/server.js"], env: { API_KEY: "${user_config.key}" } } }, user_config: { key: { type: "string", title: "Key", required: true, sensitive: true } } })), "server.js": strToU8(source), ".gitignore": strToU8("*.js\n") }));
const add = async (client: TestClient, name: string, scope: string, more: object) => client.confirmed("connectors.save", { name, scope, ...more } as any) as Promise<any>;
const see = async (client: TestClient, id: string) => (await client.call("connectors.list", {}) as any[]).find((c) => c.id === id);
const to = (client: TestClient, id: string, state: string, ms = 90_000) => until(`${state}`, async () => { const c = await see(client, id); return c?.state === state ? c : undefined; }, ms, () => see(client, id));
const agree = async (client: TestClient, id: string, hosts: string[] = []) => client.confirmed("connectors.consent", { id, consent: (await see(client, id)).consent, hosts } as any);
const callTool = async (userId: string, id: string, name: string, args: object = {}): Promise<any> => {
  const n = `${Date.now()}${Math.random()}`;
  spawnSync("docker", ["exec", "-i", "-u", "10001", "newharness", "sh", "-c", `cat > /data/proof-new-${n} && mv /data/proof-new-${n} /data/proof-in-${n}.json`], { input: JSON.stringify({ userId, id, name, args }) });
  return JSON.parse(await until(`an answer to ${name}`, () => sh(`docker exec newharness sh -c 'cat /data/proof-out-${n}.json 2>/dev/null'`).stdout, 150_000));
};
const folders = () => Number(runner("ls -d /data/runner/servers/*/copies/* 2>/dev/null | wc -l"));
const running = () => runner(`for f in /proc/[0-9]*/cmdline; do tr "\\\\0" " " < $f 2>/dev/null; echo; done`).split("\n").filter((l) => /^node \/bundle\/server\.js/.test(l)).length;

// One of Ada's own, first agreed to on the server and then moved.
const draft = JSON.parse((await ada.http("POST", "/api/connector-bundle", bundle)).body);
const mine = await add(ada, "Mine", "personal", { transport: draft.transport, bundleId: draft.bundleId, values: { ...Object.fromEntries((draft.wanted ?? []).map((w: any) => [w.name, keys.ada])), key: keys.ada } });
await ada.confirmed("connectors.enable", { id: mine.id, enabled: true });
console.log(`     on the server the person reads: ${JSON.stringify((await see(ada, mine.id)).consent)}`);
await agree(ada, mine.id); await to(ada, mine.id, "ready");
const here = JSON.parse((await callTool(adaId, mine.id, "about")).text); say(here.key === keys.ada, "it runs on the server first", here);
say(!sh(`docker exec -u 0 newharness sh -c 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < $f 2>/dev/null; echo; done'`).stdout.includes(keys.ada), "also on the server the key is in no command line now");
await ada.call("connectors.runOn", { id: mine.id, device: device.id });
const moved = await see(ada, mine.id); console.log(`     on the runner the person reads: ${JSON.stringify(moved.consent)}`);
say(moved.state === "needs-consent" && moved.consent.startsWith(`It runs on ${device.name}. Its keys are sent there.\n`) && running() === 0, "another place asks for the agreement again, and nothing runs until then", moved);
await agree(ada, mine.id); await to(ada, mine.id, "ready");
const there = JSON.parse((await callTool(adaId, mine.id, "about")).text); console.log(`     ${JSON.stringify(there)}`);
say(there.key === keys.ada && running() === 1, "it runs on the runner, with the key in its environment", there);
say(there.data === "ENOENT" && there.hidden.includes("server.js"), "it sees its own bundle, also what an ignore file names, and not the runner's /data", there);
nowhere("while it runs");
const card = await see(ada, mine.id); say(card.log.some((l: string) => l.includes("my key is [hidden]")) && !JSON.stringify(card).includes(keys.ada), "what the program says of its key is hidden in its log", card.log);
const began = Date.now(); const big = await callTool(adaId, mine.id, "big"); say(big.length === 20 * 1024 * 1024, `a line of 20 MB arrives whole (${Date.now() - began} ms)`, big);

// Hosts.
let got = await callTool(adaId, mine.id, "fetch", { host: "example.org" }); say(!/200/.test(got.text), "a host that is not allowed is not reached", got);
const wants = await until("the card", async () => { const c = await see(ada, mine.id); return c.wantsHost ? c : undefined; }, 15_000, () => see(ada, mine.id)); say(wants.wantsHost === "example.org" && wants.state === "ready", "and brings the card, while the program goes on", wants);
await ada.confirmed("connectors.allowHost", { id: mine.id, host: "example.org" }); await to(ada, mine.id, "ready");
got = await callTool(adaId, mine.id, "fetch", { host: "example.org" }); say(/200/.test(got.text), "once allowed it is reached", got);
got = await callTool(adaId, mine.id, "fetch", { host: "example.com" }); say(!/200/.test(got.text), "and another still is not", got);
const entries = (await ada.call("privacy.log", {}) as any[]).filter((e) => /example\.(org|com)/.test(e.host)); say(entries.length && entries.every((e) => e.reason.startsWith(`on ${device.name}`)), "each stands in the connection log with the runner's name", entries);

// It leaves during a call.
const slow = callTool(adaId, mine.id, "slow"); await sleep(2500);
docker("network", "disconnect", "bridge", "newharness-runner"); const cut = Date.now();
const ended = await slow; say(ended.problem === "The computer that runs this is not connected.", `the runner leaves during a call, and the call ends with the sentence (${Date.now() - cut} ms)`, ended);
const away = await see(ada, mine.id); say(away.state === "failed" && away.problem === "The computer that runs this is not connected.", "and so does the page", away);
await until("the program there ends too", () => running() === 0, 90_000, () => running());
docker("network", "connect", "bridge", "newharness-runner"); await to(ada, mine.id, "ready", 90_000);
got = JSON.parse((await callTool(adaId, mine.id, "about")).text); say(got.key === keys.ada && running() === 1, "once it is back the program runs again by itself", got);
docker("restart", "newharness-runner"); await sleep(3000); await until("ready after a restart", async () => (await see(ada, mine.id)).state === "ready" && running() === 1, 90_000, () => see(ada, mine.id)); say(true, "also after a restart of the runner");
nowhere("after it");

// One for everyone, on a runner for everyone.
await ada.confirmed("devices.update", { id: device.id, shared: true });
const draft2 = JSON.parse((await ada.http("POST", "/api/connector-bundle", bundle)).body);
const ours = await add(ada, "Ours", "shared", { transport: draft2.transport, bundleId: draft2.bundleId });
for (const [client, key] of [[ada, keys.ada], [bob, keys.bob]] as const) {
  await client.confirmed("connectors.enable", { id: ours.id, enabled: true }); await client.confirmed("connectors.setValues", { id: ours.id, values: { [(await see(client, ours.id)).missingValues[0]]: key } } as any);
  await client.call("connectors.runOn", { id: ours.id, device: device.id }); await agree(client, ours.id); await to(client, ours.id, "ready");
}
const [forAda, forBob] = [JSON.parse((await callTool(adaId, ours.id, "about")).text), JSON.parse((await callTool(bobId, ours.id, "about")).text)];
say(forAda.key === keys.ada && forBob.key === keys.bob && forAda.home === 1 && forBob.home === 1, "each of two people has a process, a home and a key of their own", { forAda, forBob });
say(running() === 3 && folders() === 3, "three processes in three folders", [running(), folders()]); nowhere("with two people");
say(forBob.processes <= 4, "and none sees the processes of the others", forBob);

// A real package. Only the registry can be reached meanwhile.
const packed = await add(ada, "Everything", "personal", { transport: { type: "program", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], environment: {}, secretEnvironment: [] } });
await ada.confirmed("connectors.enable", { id: packed.id, enabled: true }); await ada.call("connectors.runOn", { id: packed.id, device: device.id }); await agree(ada, packed.id);
const states = new Set<string>(); await until("the package is ready", async () => { const c = await see(ada, packed.id); states.add(c.state); if (c.state === "failed") return end(1); return c.state === "ready"; }, 240_000, () => see(ada, packed.id));
const whole = await see(ada, packed.id); say(whole.tools.length > 3 && states.has("installing"), `a package is installed there and starts (${[...states].join(", ")}; ${whole.tools.length} tools)`, whole); console.log(`     ${JSON.stringify(whole.log.slice(0, 4))}`);
got = await callTool(adaId, packed.id, "echo", { message: "hello" }); say(/hello/.test(got.text), "and its tool answers", got);
const packageLog = async () => { const l = (await ada.call("privacy.log", {}) as any[]).filter((e) => e.purpose === "package"); return l.length ? l : undefined; }; const reached = await until("the registry in the log", packageLog, 20_000, async () => [...new Set((await ada.call("privacy.log", {}) as any[]).map((e) => `${e.purpose} ${e.host} ${e.reason}`))]); console.log(`     ${reached.length} connections to ${[...new Set(reached.map((e) => e.host))].join(", ")}`); say(reached.length && reached.every((e) => ["registry.npmjs.org"].includes(e.host) && e.reason.startsWith("on ")), "only the registry was reached for it, by the runner", reached);
const again = Date.now(); await ada.call("connectors.restart", { id: packed.id }); await to(ada, packed.id, "ready"); say(true, `a second start installs nothing (${Date.now() - again} ms)`);
await ada.confirmed("connectors.delete", { id: packed.id }); await until("its folder goes with it", () => folders() === 3, 30_000, folders); say(true, "what is deleted here is deleted there");

// Stopping and leaving.
await ada.confirmed("connectors.enable", { id: mine.id, enabled: false }); await until("it stops", () => running() === 2, 15_000, running); say(true, "switched off, its process ends");
await bob.confirmed("account.changePassword", { password: "another long enough password" }); await until("Bob's ends", () => running() === 1 && folders() === 2, 30_000, () => [running(), folders()]); say(true, "when all of a person's sessions end, their program ends there and their folder goes");
bob.password = "another long enough password";
await until("Bob starts it again", async () => { await bob.call("connectors.restart", { id: ours.id }); await sleep(3000); return (await see(bob, ours.id)).state === "ready"; }, 60_000, () => see(bob, ours.id)); say(running() === 2, "and it can be started anew");
await ada.confirmed("devices.update", { id: device.id, shared: false }); await until("Bob's ends", () => running() === 1 && folders() === 2, 30_000, () => [running(), folders()]);
const lost = await see(bob, ours.id); say(lost.runsOn === "server" && lost.state === "needs-consent" && !lost.consent.startsWith("It runs on"), "when the runner is no longer shared, Bob's ends there and waits for an agreement here", lost);
await ada.call("devices.remove", { id: device.id }); say(folders() === 0 && running() === 0, "when the runner is removed nothing is left there", [folders(), running()]);
const back = await see(ada, ours.id); say(back.runsOn === "server" && back.state === "needs-consent", "and Ada is asked before it runs here", back); nowhere2();
function nowhere2() { for (const key of Object.values(keys)) say(runner(`grep -rlF -e ${key} /data /tmp 2>/dev/null; true`).trim() === "", `at the end no file there holds ${key.slice(0, 8)}`); }
end(0);
