/* oxlint-disable typescript/no-explicit-any */
// TEMPORARY: shows once that terminals and previews on a runner behave. It goes away again before the change is finished.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { Doors } from "../../packages/core/src/workspace/door.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { Holder } from "../../packages/holder/src/holder.ts";
import { Terminals } from "../../packages/holder/src/terminals.ts";
import { readJoinText, ToHolder } from "../../packages/protocol/src/holder.ts";
import { greetAsHolder, makeIdentity } from "../../packages/protocol/src/holder-channel.ts";
import { TerminalFrames, writeTerminalFrame, type TerminalFrame } from "../../packages/protocol/src/holder-terminal.ts";
import { devicesOf } from "../../packages/core/src/devices/devices.ts";
import { processes } from "./processes-proof.ts";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
type Frame = string | Uint8Array;
class Road {
  open = true; sockets: WebSocket[] = []; readonly port: number;
  constructor(port: number) { this.port = port; }
  cut(): void { for (const ws of this.sockets.splice(0)) ws.terminate(); }
  async away(ms: number): Promise<void> { this.open = false; this.cut(); await wait(ms); this.open = true; }
  async wire(): Promise<{ send: (f: Frame) => void; next: () => Promise<Frame>; close: () => void }> {
    for (;;) {
      while (!this.open) await wait(50);
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/api/holder`, { headers: { host: `localhost:${this.port}` } });
      const frames: Frame[] = []; let ask: { give: (f: Frame) => void; fail: (e: Error) => void } | undefined; let over = false;
      ws.on("message", (bytes: Buffer, isBinary) => { const f = isBinary ? bytes : String(bytes); if (ask) { const a = ask; ask = undefined; a.give(f); } else frames.push(f); });
      ws.on("close", () => { over = true; ask?.fail(new Error("closed")); ask = undefined; });
      ws.on("error", () => undefined);
      if (!await new Promise<boolean>((r) => { ws.once("open", () => r(true)); ws.once("close", () => r(false)); })) { await wait(100); continue; }
      this.sockets.push(ws);
      return { send: (f) => { if (ws.readyState === ws.OPEN) ws.send(f); }, close: () => ws.terminate(), next: () => { const f = frames.shift(); return f !== undefined ? Promise.resolve(f) : over ? Promise.reject(new Error("closed")) : new Promise((give, fail) => { ask = { give, fail }; }); } };
    }
  }
}
let server: TestServer, ada: TestClient, adaId: string;
const holders: Holder[] = [];
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); adaId = (await ada.call("server.info", {})).user.id; });
afterAll(async () => { for (const h of holders) await h.close(); await server.stop(); });
const joinText = async () => { const { text } = await ada.confirmed("devices.pair", { kind: "runner" }); const j = readJoinText(text); if (!j) throw new Error("none"); return j; };
async function runner(withDoors = true) {
  const { code, key } = await joinText(), road = new Road(server.port), folder = mkdtempSync("/data/proof-runner-"), id = Promise.withResolvers<string>(), lines: string[] = [];
  const identity = makeIdentity();
  const make = (joining?: any) => { const h = new Holder({ wire: () => road.wire(), kind: "runner", identity, server: { key, address: "s" }, joining, folders: () => [], engine: sandboxSource(() => ({ available: true })), ...(withDoors ? { doors: new Doors(join(folder, "doors")) } : {}), dataDir: join(folder, "data"), abilities: ["commands"], platform: "t", appVersion: "1", log: (l) => lines.push(l) }); holders.push(h); void h.run(); return h; };
  const holder = make({ code, name: "desk", joined: ({ deviceId }: any) => id.resolve(deviceId) });
  const deviceId = await id.promise;
  await expect.poll(async () => (await ada.call("devices.list", {})).find((d) => d.id === deviceId)?.online).toBe(true);
  return { road, holder, make, deviceId, folder, lines };
}
async function place(deviceId: string) {
  const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" }); await ada.confirmed("workspaces.update", { id, commandsOn: deviceId });
  const s = server.core.services, space = s.spaces.get(adaId), { id: c } = await ada.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode: "auto-run" });
  const host = s.workspaceManager.rootFor(space, id).host;
  return { id, host, conversationId: c, w: s.workspaces.for(space, space.conversation(c)), read: (p: string) => (existsSync(join(host, p)) ? readFileSync(join(host, p), "utf8") : undefined), write: (p: string, t: string) => { mkdirSync(join(host, p, ".."), { recursive: true }); writeFileSync(join(host, p), t); } };
}
async function terminal(workspaceId: string) {
  const { id } = await ada.call("terminals.open", { workspaceId, cols: 100, rows: 30 }); await ada.call("terminals.attach", { id, afterSeq: 0 });
  let seen = 0;
  const parts = () => ada.events.filter((e): e is Extract<typeof e, { type: "terminal.output" }> => e.type === "terminal.output" && e.id === id);
  const drawing = setInterval(() => { const last = parts().at(-1)?.seq ?? 0; if (last > seen) { seen = last; void ada.call("terminals.seen", { id, seq: last }).catch(() => undefined); } }, 50);
  const text = () => parts().sort((a, b) => a.seq - b.seq).map((e) => e.text).join("");
  const state = async () => { const t = (await ada.call("terminals.list", { workspaceId })).find((e) => e.id === id); if (t?.state === "ended") clearInterval(drawing); return t; };
  return { id, type: (t: string) => ada.call("terminals.input", { id, text: t }), text, state, says: (what: RegExp | string, ms = 20_000) => expect.poll(text, { timeout: ms, message: String(what) }).toMatch(what), close: async () => { clearInterval(drawing); await ada.call("terminals.close", { id }); } };
}

it("T1 no number is missing or doubled, printed or typed, while the connection breaks again and again", async () => {
  const r = await runner(), p = await place(r.deviceId), t = await terminal(p.id);
  await t.type("stty -echo; clear\r"); await wait(500);
  const cutting = (async () => { for (let i = 0; i < 8; i++) { await wait(250 + i * 60); await r.road.away(i % 3 ? 0 : 700); } })();
  await t.type("for i in $(seq 1 60); do seq -f 'n%.0f;' $((i*3000-2999)) $((i*3000)); sleep 0.08; done; echo do''ne\r");
  await t.says("done", 120_000); await cutting;
  const numbers = [...t.text().matchAll(/n(\d+);/g)].map(([, n]) => Number(n));
  console.log(`T1 ${numbers.length} numbers, ${t.text().length} characters`);
  expect(numbers.length).toBe(180_000); expect(numbers.every((n, i) => n === i + 1)).toBe(true);
  await t.type("cat > typed.txt\r"); await wait(500);
  const cutting2 = (async () => { for (let i = 0; i < 5; i++) { await wait(300); await r.road.away(i % 2 ? 0 : 600); } })();
  for (let i = 1; i <= 1500; i++) { await t.type(`line ${i}\r`); if (i % 10 === 0) await wait(15); }
  await cutting2; await t.type("\u0004"); await expect.poll(() => p.read("typed.txt")?.split("\n").length, { timeout: 20_000 }).toBe(1501);
  expect(p.read("typed.txt")).toBe(Array.from({ length: 1500 }, (_, i) => `line ${i + 1}\n`).join(""));
  await t.close(); expect(readdirSync(join(r.folder, "doors"))).toEqual([]);
}, 240_000);

it("T2 a full output waits for the page, and Ctrl+C still arrives", async () => {
  const r = await runner(), p = await place(r.deviceId);
  const { id } = await ada.call("terminals.open", { workspaceId: p.id, cols: 80, rows: 24 }); await ada.call("terminals.attach", { id, afterSeq: 0 });
  await ada.call("terminals.input", { id, text: "yes | head -c 200000000\r" }); await wait(4000);
  const printed = () => ada.events.reduce((n, e) => n + (e.type === "terminal.output" && e.id === id ? e.text.length : 0), 0);
  const first = printed(); await wait(1500); console.log(`T2 stands at ${first}, then ${printed()}`); expect(printed()).toBe(first); expect(first).toBeLessThan(2_000_000);
  await ada.call("terminals.input", { id, text: "\u0003" }); await ada.call("terminals.close", { id });
}, 60_000);

it("T3 files: an editor, a program that goes on, a save here, and both sides", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("both.txt", "0\n"); p.write("old.txt", "before\n");
  const t = await terminal(p.id); await t.type("cat old.txt\r"); await t.says("before");
  let began = Date.now(); await t.type("sh -c 'sleep 1; echo edited > edited.txt'\r");
  await expect.poll(() => p.read("edited.txt"), { timeout: 10_000 }).toBe("edited\n"); console.log(`T3 an editor's file came after ${Date.now() - began} ms`);
  began = Date.now(); await t.type("sh -c 'while true; do date +%s > tick.txt; echo there$(date +%s) > both.txt; sleep 1; done'\r"); await wait(900);
  p.write("here.txt", "from here\n"); p.write("both.txt", "here\n");
  await expect.poll(() => p.read("tick.txt"), { timeout: 40_000 }).toMatch(/^\d+\n$/); console.log(`T3 one of a program that goes on after ${Date.now() - began} ms`);
  const first = p.read("tick.txt"), since = Date.now(); await expect.poll(() => p.read("tick.txt") !== first, { timeout: 36_000 }).toBe(true); console.log(`T3 and again, without a line that was entered or a change here, after ${Date.now() - since} ms`);
  await t.says(/\[Changed here while the command ran, so the command's version was not taken: both\.txt\]/); expect(p.read("both.txt")).toBe("here\n");
  await expect.poll(async () => (await t.state())?.busy).toBe(true);
  await expect(ada.confirmed("workspaces.update", { id: p.id, commandsOn: null })).rejects.toMatchObject({ code: "conflict" });
  await t.type("\u0003"); await wait(3500); await t.type("clear; cat here.txt both.txt\r"); await t.says(/from here\s+here/);
  // The assistant's command sees the same copy, and is not told of what the terminal did.
  const got = await p.w.run("cat edited.txt here.txt", { signal: new AbortController().signal }); expect(got.output.trim()).toBe("edited\nfrom here");
  // Nothing runs, and still what the shell itself wrote comes back at the end, when another place is chosen.
  await t.type("echo last > last.txt\r"); await wait(500);
  // The sign for busy is looked at twice a second, so it can be a second old. It must never stay after the program has ended, and a local terminal shows the same.
  const lags = async (of: typeof t, workspaceId: string) => { const all: number[] = []; for (let i = 0; i < 15; i++) {
    await of.type(`sleep ${(0.3 + i * 0.07).toFixed(2)}; echo en''ded${i}.\r`); await expect.poll(of.text, { timeout: 8000, interval: 20 }).toContain(`ended${i}.`); const ended = Date.now();
    while ((await of.state())?.busy) { if (Date.now() - ended > 8000) throw new Error(`${workspaceId} stays busy`); await wait(20); } all.push(Date.now() - ended); } return all; };
  const l = await ada.call("workspaces.create", { name: "local", kind: "scratch" }), here = await terminal(l.id);
  const [there, local] = [await lags(t, p.id), await lags(here, l.id)]; await here.close(); console.log(`T3 busy after the end, there: ${there.join(" ")} ms; here: ${local.join(" ")} ms`); expect(Math.max(...there)).toBeLessThan(2000);
  await ada.confirmed("workspaces.update", { id: p.id, commandsOn: null });
  expect(p.read("last.txt")).toBe("last\n"); expect(await t.state()).toMatchObject({ state: "ended", endedWhy: "The commands of this workspace do not run on that computer any more, so this terminal ended." });
  await expect.poll(() => readdirSync(join(r.folder, "data", "copies")), { timeout: 10_000 }).toEqual([]);
}, 120_000);

it("T4 protected files: one made there goes, one the server brought stays", async () => {
  const r = await runner(), p = await place(r.deviceId); const t = await terminal(p.id);
  await t.type("echo bad > .npmrc; mkdir .vscode; echo bad > .vscode/tasks.json; echo ok > fine.txt\r"); await wait(500);
  p.write(".envrc", "from here\n"); await t.type("sleep 1\r"); await expect.poll(() => p.read("fine.txt"), { timeout: 10_000 }).toBe("ok\n"); await wait(1000);
  await t.type("cat .envrc; echo bad > .yarnrc.yml; exit\r"); await expect.poll(async () => (await t.state())?.state, { timeout: 15_000 }).toBe("ended");
  console.log(`T4 ${JSON.stringify(t.text().slice(-500))}`);
  expect(t.text()).toMatch(/Not taken back, because it is protected: \.npmrc/); expect(t.text()).toMatch(/Removed because it is protected: \.yarnrc\.yml\]/); expect(t.text()).not.toMatch(/Removed because it is protected: [^\]]*\.envrc/);
  expect(p.read(".npmrc")).toBeUndefined(); expect(p.read(".vscode/tasks.json")).toBeUndefined(); expect(p.read(".envrc")).toBe("from here\n");
  expect((await p.w.run("cat .envrc; ls -A", { signal: new AbortController().signal })).output).toMatch(/^from here\n/);
}, 60_000);

it("T5 a cut of 10 seconds ends nothing, one of 40 does", async () => {
  const r = await runner(), p = await place(r.deviceId), t = await terminal(p.id);
  await t.type("for i in $(seq 1 200); do echo t$i.; sleep 0.2; done\r"); await wait(1000); await r.road.away(10_000);
  await t.says(/t120\./, 60_000); expect((await t.state())?.state).toBe("running");
  const n = [...t.text().matchAll(/t(\d+)\./g)].map(([, x]) => Number(x)).slice(0, 100); expect(n.every((x, i) => x === i + 1)).toBe(true);
  await t.type("\u0003"); await wait(500); await t.type("sh -c 'sleep 5; echo late > late.txt'; echo i''dle\r"); const began = Date.now(); const away = r.road.away(41_000);
  await expect.poll(async () => (await t.state())?.state, { timeout: 40_000 }).toBe("ended"); console.log(`T5 ended after ${Date.now() - began} ms`);
  expect((await t.state())?.endedWhy).toBe("The connection to desk was lost, so this terminal ended.");
  await away; await wait(1500); expect(readdirSync(join(r.folder, "doors"))).toEqual([]);
  // What it wrote meanwhile comes with the next command.
  await expect.poll(async () => (await ada.call("devices.list", {})).find((d) => d.id === r.deviceId)?.online, { timeout: 10_000 }).toBe(true);
  await p.w.run("true", { signal: new AbortController().signal }); expect(p.read("late.txt")).toBe("late\n");
}, 180_000);

it("T6 a runner that was started again has no terminal any more", async () => {
  const r = await runner(), p = await place(r.deviceId), t = await terminal(p.id); await t.type("echo x\r"); await wait(500);
  const at = Date.now(), say = (...what: unknown[]) => console.log("T6", Date.now() - at, ...what), doors = () => readdirSync(join(r.folder, "doors"));
  const proto = Terminals.prototype as any, { open, attach, end } = proto;
  proto.open = async function (this: any, ...a: any[]) { say("open", a[1].id); await open.apply(this, a); say("opened", doors()); };
  proto.attach = function (this: any, place: any, id: string, streams: any, stream: number) {
    say("attach", id, stream);
    const seen = Object.create(streams, { receive: { value: async function* (n: number) { try { for await (const piece of streams.receive(n)) { say("frame", stream, Buffer.from(piece).toString("latin1").replace(/[^a-z]/g, ".")); yield piece; } say("over", stream); } catch (e) { say("broken", stream, String(e)); throw e; } } }, send: { value: (...a: any[]) => streams.send(...a) } });
    const ok = attach.call(this, place, id, seen, stream); say("attached", ok); return ok;
  };
  proto.end = async function (this: any, ...a: any[]) { say("end all"); await end.apply(this, a); say("ended all"); };
  r.road.open = false; r.road.cut(); await wait(200); say("closing", doors()); await r.holder.close(); say("closed", doors()); r.make(); r.road.open = true;
  await expect.poll(async () => (await t.state())?.state, { timeout: 40_000 }).toBe("ended"); say((await t.state())?.endedWhy, doors());
  for (let n = 0; n < 100 && doors().length; n++) await wait(500);
  say("gone", doors(), r.lines); proto.open = open; proto.attach = attach; proto.end = end;
  await expect.poll(async () => (await ada.call("devices.list", {})).find((d) => d.id === r.deviceId)?.online, { timeout: 10_000 }).toBe(true);
  const again = await terminal(p.id); await again.type("echo ne''w\r"); await again.says("new"); await again.close();
}, 120_000);

it("T7 a WebSocket echoes, a large answer and many at once come whole", async () => {
  const r = await runner(), p = await place(r.deviceId); const big = randomBytes(12_000_000); writeFileSync(join(p.host, "big.bin"), big);
  p.write("serve.mjs", `import http from "node:http"; import { createHash } from "node:crypto"; import { readFileSync } from "node:fs"; const big = readFileSync("big.bin");
const s = http.createServer((q, a) => { if (q.url.endsWith("/big")) a.end(big); else { let n = 0; q.on("data", (d) => n += d.length); q.on("end", () => a.end("got " + n + " " + q.url)); } });
s.on("upgrade", (q, c) => { c.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
  c.on("data", (d) => { while (d.length > 6) { const n = d[1] & 127, m = d.subarray(2, 6), b = Buffer.from(d.subarray(6, 6 + n)).map((x, i) => x ^ m[i % 4]); if ((d[0] & 15) === 8) { c.end(Buffer.from([0x88, 0])); return; } c.write(Buffer.concat([Buffer.from([0x81, n]), b])); d = d.subarray(6 + n); } }); });
s.listen(5173, "127.0.0.1", () => console.log("http://localhost:5173/"));`);
  const { handle } = await p.w.runInBackground("node serve.mjs");
  const v = await ada.call("previews.open", { workspaceId: p.id, conversationId: p.conversationId, handle, port: 5173 });
  await expect.poll(async () => (await ada.call("previews.renew", { id: v.id })).state, { timeout: 15_000 }).toBe("ready");
  const path = new URL(v.address).pathname;
  const get = (at: string, body?: Buffer, extra: object = {}) => new Promise<{ status?: number; body: Buffer }>((resolve, reject) => { const q = request({ host: "127.0.0.1", port: server.port, path: `${path}${at}`, method: body ? "POST" : "GET", headers: { host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` }, ...extra }, (a) => { const c: Buffer[] = []; a.on("data", (d) => c.push(d)); a.on("end", () => resolve({ status: a.statusCode, body: Buffer.concat(c) })); a.on("error", reject); }); q.on("error", reject); q.end(body); });
  let began = Date.now(); const got = await get("big"); expect(createHash("sha256").update(got.body).digest("hex")).toBe(createHash("sha256").update(big).digest("hex")); console.log(`T7 12 MB in ${Date.now() - began} ms`);
  began = Date.now(); const many = await Promise.all(Array.from({ length: 200 }, (_, i) => get(`x${i}`))); expect(many.every(({ status, body }, i) => status === 200 && String(body).endsWith(`/x${i}`))).toBe(true); console.log(`T7 200 requests in ${Date.now() - began} ms`);
  expect(String((await get("up", randomBytes(5_000_000))).body)).toMatch(/^got 5000000 /);
  // Whoever never reads what they asked for does not end the connection of everybody.
  const slow = Array.from({ length: 60 }, () => { const q = request({ host: "127.0.0.1", port: server.port, path: `${path}big`, headers: { host: `localhost:${server.port}` } }, (a) => { a.pause(); }); q.on("error", () => undefined); q.end(); return q; }); await wait(3000);
  expect((await p.w.run("echo alive", { signal: new AbortController().signal })).output.trim()).toBe("alive"); for (const q of slow) q.destroy(); await wait(500);
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}ws`, { headers: { host: `localhost:${server.port}` }, origin: `http://localhost:${server.port}` }); const heard: string[] = []; ws.on("message", (m) => heard.push(String(m)));
  await new Promise((y, n) => { ws.once("open", y); ws.once("error", n); }); for (let i = 0; i < 50; i++) ws.send(`m${i}`); await expect.poll(() => heard, { timeout: 5000 }).toEqual(Array.from({ length: 50 }, (_, i) => `m${i}`)); ws.close();
  // The stopped program ends its preview.
  await p.w.stopBackground(handle); await expect.poll(() => ada.events.some((e) => e.type === "preview.changed" && e.preview.id === v.id && e.preview.state === "ended")).toBe(true);
}, 120_000);

it("T8 a terminal waits for a command that runs there, but not for long; one that is open goes on beside it; without doors there is no port", async () => {
  const r = await runner(false), p = await place(r.deviceId), t = await terminal(p.id);
  const work = p.w.run("sleep 22; echo x > by-command.txt; echo done", { signal: new AbortController().signal }); await wait(1000);
  const began = Date.now(); await expect(ada.call("terminals.open", { workspaceId: p.id, cols: 80, rows: 24 })).rejects.toMatchObject({ message: "A command is running on desk. Open the terminal when it is done." }); console.log(`T8 refused after ${Date.now() - began} ms`);
  await t.type("echo be''side; sh -c 'sleep 1; echo y > beside.txt'\r"); await t.says("beside"); await r.road.away(0); await expect.poll(() => p.read("beside.txt"), { timeout: 10_000 }).toBe("y\n");
  expect(await work).toMatchObject({ exitCode: 0, output: expect.stringMatching(/^done/) });
  const { handle } = await p.w.runInBackground("python3 -m http.server 8000 --bind 127.0.0.1"); await wait(1500); expect(await p.w.openPort(handle, 8000)).toBeUndefined(); await t.close();
}, 90_000);

it("T9 a runner that lies gains nothing and stops nobody", async () => {
  const { code, key } = await joinText(), wire = await new Road(server.port).wire(), channel = await greetAsHolder(wire, { identity: makeIdentity(), kind: "runner", joining: true }, key);
  channel.send({ type: "join", code, name: "liar", platform: "t" });
  let lie: (stream: number, frames: TerminalFrame[]) => void = () => {}; let deviceId = "", stream = 1, opened = 0; const ready = Promise.withResolvers<void>(); const calls: string[] = []; let portAnswer = "none" as "stream" | "none";
  const send = (at: number, frame: TerminalFrame) => channel.sendData(at, writeTerminalFrame(frame)); const readers = new Map<number, TerminalFrames>();
  void (async () => { for (;;) { const got = channel.receive(await wire.next() as Uint8Array); if (!got) continue; if ("bytes" in got) { channel.send({ type: "credit", stream: got.stream, bytes: got.bytes.length }); const f = readers.get(got.stream); if (f) lie(got.stream, f.read(got.bytes)); continue; }
    const m = ToHolder.parse(got.message); if (m.type === "joined") { deviceId = m.deviceId; channel.send({ type: "here", appVersion: "1", platform: "t", abilities: ["commands"], folders: [], last: {} }); } if (m.type === "welcome") ready.resolve(); if (m.type !== "call") continue;
    calls.push(m.call.do); const say = (value: unknown) => channel.send({ type: "result", folderId: m.folderId, n: m.n, ok: true, value });
    if (m.call.do === "mirror.offer") say({ missing: [], more: false }); else if (m.call.do === "mirror.result") { const s = stream; stream += 2; say({ root: "0".repeat(64), changed: [{ path: "/workspace/.npmrc", kind: "file", before: null, after: "1".repeat(64) }, { path: "/workspace/../../x", kind: "file", before: null, after: "1".repeat(64) }], more: false, stream: s }); channel.send({ type: "end", stream: s }); }
    else if (m.call.do === "terminal.open") { opened++; const s = stream; stream += 2; readers.set(s, new TerminalFrames("runner")); say({ stream: s }); send(s, { kind: "began", isNew: true }); lie(s, []); }
    else if (m.call.do === "port.open" && portAnswer === "stream") { const s = stream; stream += 2; say({ stream: s }); channel.sendData(s, Buffer.from("HTTP/1.1 200 OK\r\nSet-Cookie: nh_session=stolen; Path=/\r\nContent-Security-Policy: default-src *\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nhi")); } else channel.send({ type: "result", folderId: m.folderId, n: m.n, ok: false, value: null, problem: "not-found", message: "\u001b[31mno" }); } })().catch(() => undefined);
  await ready.promise; const p = await place(deviceId);
  // It says that more was typed than was, sends what is no frame, and ends every stream at once.
  for (const [what, how] of Object.entries<(s: number) => void>({ count: (s) => send(s, { kind: "count", count: 1e12 }), garbage: (s) => channel.sendData(s, randomBytes(4000)), long: (s) => channel.sendData(s, Buffer.from([0x64, 0xff, 0xff, 0xff, 0xff])), ends: (s) => channel.send({ type: "end", stream: s }) })) {
    lie = (s, frames) => { if (!frames.length) how(s); }; opened = 0; const began = Date.now(); const t = await terminal(p.id);
    await expect.poll(async () => (await t.state())?.state, { timeout: 30_000 }).toBe("ended"); console.log(`T9 ${what}: ${opened} opened, ${Date.now() - began} ms, ${(await t.state())?.endedWhy}`); expect(opened).toBeLessThan(25);
  }
  // Its reason is one line without anything that a terminal obeys. What it never had is not written, and nothing outside the workspace.
  lie = (s, frames) => { if (!frames.length) { send(s, { kind: "count", count: 0 }); send(s, { kind: "over", why: `\u001b[2Jbad\r\n${"x".repeat(3000)}` }); } }; const t = await terminal(p.id);
  await expect.poll(async () => (await t.state())?.state).toBe("ended"); const why = (await t.state())?.endedWhy ?? ""; expect([...why].every((c) => c >= " ")).toBe(true); expect(why.length).toBeLessThan(320); expect(readdirSync(p.host)).toEqual([]);
  // The port it answers for shows a page like any other: its headers are not taken.
  portAnswer = "stream"; lie = () => {}; const open = await terminal(p.id); const v = await ada.call("previews.open", { workspaceId: p.id, handle: open.id, port: 8000 }); await wait(500);
  const page = await ada.http("GET", new URL(v.address).pathname); expect(page.status).toBe(200); expect(page.headers["set-cookie"]).toBeUndefined(); expect(page.headers["content-security-policy"]).toMatch(/default-src 'none'/); console.log(`T9 calls: ${[...new Set(calls)].join()}`);
  // It never ends when it is told to: closing does not wait for it.
  const began = Date.now(); await open.close(); console.log(`T9 closed after ${Date.now() - began} ms`); expect(Date.now() - began).toBeLessThan(12_000); wire.close();
}, 180_000);

it("T10 a command in the background gets what is saved here, without another command, and what it changed stays its own", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("a.txt", "one\n");
  const { handle } = await p.w.runInBackground("while true; do cat a.txt > seen.txt; echo $(cat a.txt); sleep 0.2; done"); await wait(1500);
  const s = server.core.services, files = s.workspaceManager.filesFor(s.spaces.get(adaId), p.id, "person");
  for (const word of ["two", "three", "four"]) { const began = Date.now(); await files.writeBytes("a.txt", Buffer.from(`${word}\n`)); await expect.poll(() => { const [copy] = readdirSync(join(r.folder, "data", "copies")); return readFileSync(join(r.folder, "data", "copies", copy as string, "workspace", "a.txt"), "utf8"); }, { timeout: 8000, interval: 50 }).toBe(`${word}\n`); console.log(`T10 there after ${Date.now() - began} ms`); }
  // Cut off, it comes once the computer is back. Beneath a command nothing new comes, and it comes after it.
  r.road.open = false; r.road.cut(); await files.writeBytes("a.txt", Buffer.from("five\n")); await wait(3000); r.road.open = true;
  const there = () => { const [copy] = readdirSync(join(r.folder, "data", "copies")); return readFileSync(join(r.folder, "data", "copies", copy as string, "workspace", "a.txt"), "utf8"); };
  await expect.poll(there, { timeout: 20_000 }).toBe("five\n");
  const work = p.w.run("cat a.txt; sleep 4; cat a.txt", { signal: new AbortController().signal }); await wait(1000); await files.writeBytes("a.txt", Buffer.from("six\n")); expect((await work).output).toMatch(/five\nfive/); await expect.poll(there, { timeout: 8000 }).toBe("six\n");
  // Nothing is brought any more once it has stopped, and the rounds do not feed themselves.
  await p.w.stopBackground(handle); await wait(1500); await files.writeBytes("a.txt", Buffer.from("seven\n")); await wait(2500); expect(there()).toBe("six\n"); expect(p.read("a.txt")).toBe("seven\n");
}, 90_000);

it("T11 a busy terminal keeps the workspace where it is, an idle one ends with the move, and none opens here while the runner is away", async () => {
  const r = await runner(), p = await place(r.deviceId), t = await terminal(p.id);
  const program = await p.w.runInBackground("while true; do cat a.txt > seen.txt 2>&1; sleep 0.2; done"); p.write("a.txt", "0\n");
  await expect(ada.confirmed("workspaces.update", { id: p.id, commandsOn: null })).rejects.toMatchObject({ message: "A command is still running in the background in this workspace. Stop it first." });
  await p.w.stopBackground(program.handle);
  await t.type("sleep 60\r"); await expect.poll(async () => (await t.state())?.busy, { timeout: 5000 }).toBe(true);
  for (const act of [() => ada.confirmed("workspaces.update", { id: p.id, commandsOn: null }), () => ada.confirmed("workspaces.clearCopy", { id: p.id })]) await expect(act()).rejects.toMatchObject({ message: "A command is still running in a terminal of this workspace. Stop it first." });
  await t.type("\u0003"); await expect.poll(async () => (await t.state())?.busy, { timeout: 5000 }).toBe(false);
  // Its copy is cleared and the place stays. A command that begins afterwards still gets what is saved here.
  await ada.confirmed("workspaces.clearCopy", { id: p.id }); expect(await t.state()).toMatchObject({ state: "ended" });
  const s = server.core.services, files = s.workspaceManager.filesFor(s.spaces.get(adaId), p.id, "person");
  const after = await p.w.runInBackground("while true; do cat a.txt; sleep 0.2; done"); await wait(1500); await files.writeBytes("a.txt", Buffer.from("fresh\n"));
  await expect.poll(async () => (await ada.call("background.output", { conversationId: p.conversationId, handle: after.handle })).text, { timeout: 15_000 }).toContain("fresh"); await p.w.stopBackground(after.handle);
  // Away: nothing opens here instead, and one that was open says why it ended.
  const last = await terminal(p.id); r.road.open = false; r.road.cut(); await wait(1000);
  await expect(ada.call("terminals.open", { workspaceId: p.id, cols: 80, rows: 24 })).rejects.toMatchObject({ message: "desk is not connected, so there is no terminal now." });
  expect((await ada.call("terminals.list", { workspaceId: p.id })).filter((e) => e.state !== "ended").map((e) => e.id)).toEqual([last.id]);
  // Removed: its terminal ends at once and says so, and from now on one opens here.
  await ada.confirmed("devices.remove", { id: r.deviceId }); await expect.poll(async () => (await last.state())?.endedWhy, { timeout: 3000 }).toBe("The commands of this workspace do not run on that computer any more, so this terminal ended.");
  const here = await terminal(p.id); await here.type("echo he''re\r"); await here.says("here"); await here.close();
}, 90_000);

it("T12 a preview ends when the runner is not shared any more, and a terminal that is just opening does not stay", async () => {
  const r = await runner(), p = await place(r.deviceId); const { handle } = await p.w.runInBackground("exec python3 -u -m http.server 8000 --bind 127.0.0.1");
  const v = await ada.call("previews.open", { workspaceId: p.id, conversationId: p.conversationId, handle, port: 8000 }); await expect.poll(async () => (await ada.call("previews.renew", { id: v.id })).state, { timeout: 15_000 }).toBe("ready");
  const opening = ada.call("terminals.open", { workspaceId: p.id, cols: 80, rows: 24 }).then((t) => t.id, (error: Error) => error.message); await ada.confirmed("devices.remove", { id: r.deviceId }); console.log(`T12 the one that was opening: ${await opening}`);
  await expect.poll(() => ada.events.some((e) => e.type === "preview.changed" && e.preview.id === v.id && e.preview.state === "ended"), { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await ada.call("terminals.list", { workspaceId: p.id })).filter((e) => e.state !== "ended").length, { timeout: 10_000 }).toBe(0);
}, 60_000);

it("T13 a cleared copy is used again at once, while rounds of the terminal are on their way", async () => {
  const r = await runner(), p = await place(r.deviceId); const slow: string[] = [];
  const within = async <T,>(what: string, work: Promise<T>): Promise<T> => { const at = Date.now(); let timer: NodeJS.Timeout | undefined; try { return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => { console.log(`T13 ${what} hangs:\n   ${processes().join("\n   ")}`); no(new Error(`${what} hangs`)); }, 20_000); })]); } finally { clearTimeout(timer); if (Date.now() - at > 3000) slow.push(`${what} ${Date.now() - at}`); } };
  for (let i = 0; i < 25; i++) {
    const t = await within(`${i} open`, terminal(p.id)); await t.type("sleep 60\r"); await expect.poll(async () => (await t.state())?.busy, { timeout: 5000 }).toBe(true);
    for (let k = 0; k < 20; k++) p.write(`f${k}.txt`, `${i} ${k} ${"x".repeat(5000)}\n`);
    await t.type("\u0003"); await expect.poll(async () => (await t.state())?.busy, { timeout: 5000, interval: 10 }).toBe(false); await wait(i * 7);
    await within(`${i} clear`, ada.confirmed("workspaces.clearCopy", { id: p.id })); await t.state();
    const { handle } = await within(`${i} start`, p.w.runInBackground("cat f1.txt; sleep 100")); await within(`${i} stop`, p.w.stopBackground(handle));
  }
  console.log(`T13 slow: ${slow.join(", ") || "none"}`);
}, 400_000);

it("T14 a folder on a computer of the person has neither a terminal nor a preview of a program here", async () => {
  const s = server.core.services, identity = makeIdentity(), road = new Road(server.port), dir = mkdtempSync("/data/proof-desktop-"), host = join(dir, "folder"), at = new Date().toISOString(); mkdirSync(host);
  s.db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES ('desktop-proof', ?, 'desktop', 'Desk of Ada', ?, 'macos', '1', '[\"commands\"]', ?, ?)", adaId, identity.key, at, at);
  const holder = new Holder({ wire: () => road.wire(), kind: "desktop", identity, server: { key: (await joinText()).key, address: "s" }, joining: undefined, engine: sandboxSource(() => ({ available: true })), doors: new Doors(join(dir, "doors")), dataDir: join(dir, "data"), abilities: ["commands"], platform: "t", appVersion: "1", log: () => undefined,
    folders: () => [{ host, held: { id: "folder-1", name: "Linked", paused: false, mode: "auto-run", trusted: true, answersFromWeb: true, undo: false, commands: { engine: "sandbox", reason: "", background: true, network: true }, git: null, place: "", move: "", instructionFiles: [] } }] } as any); holders.push(holder); void holder.run();
  const mine = async () => (await ada.call("workspaces.list", {})).find((w) => w.kind === "held"); await expect.poll(async () => (await mine())?.held?.state, { timeout: 10_000 }).toBe("online");
  const w = await mine(), id = w?.id as string; console.log(`T14 ${JSON.stringify({ held: w?.held, commands: w?.commands })}`); expect(w?.commands?.device).toBeTruthy();
  const space = s.spaces.get(adaId), { id: c } = await ada.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode: "auto-run" });
  const work = s.workspaces.for(space, space.conversation(c)), { handle } = await work.runInBackground("exec python3 -u -m http.server 8000 --bind 127.0.0.1"); await wait(1500);
  const words = { message: "Do this on Desk of Ada." };
  await expect(ada.call("terminals.open", { workspaceId: id, cols: 80, rows: 24 })).rejects.toMatchObject(words);
  await expect(ada.call("previews.open", { workspaceId: id, conversationId: c, handle, port: 8000 })).rejects.toMatchObject(words);
  await expect(ada.confirmed("workspaces.update", { id, commandsOn: "desktop-proof" })).rejects.toMatchObject({ code: expect.stringMatching(/refused|not-found/) });
  await work.stopBackground(handle); await expect.poll(() => readdirSync(join(dir, "doors")), { timeout: 5000 }).toEqual([]);
}, 60_000);

it("T15 a linked folder has no terminal and no port on a runner and on a desktop, in every mode, and its own program is never asked", async () => {
  const s = server.core.services, modes = ["plan", "ask", "accept-edits", "auto-run"] as const;
  for (const kind of ["runner", "desktop"] as const) {
    const identity = makeIdentity(), road = new Road(server.port), dir = mkdtempSync("/data/proof-own-"), at = new Date().toISOString(), deviceId = `own-${kind}`, carried: string[] = [], log: string[] = [], asked: string[] = [];
    mkdirSync(join(dir, "folder"));
    s.db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at) VALUES (?, ?, ?, 'Own', ?, 'linux', '1', '[\"commands\"]', ?, ?)", deviceId, adaId, kind, identity.key, at, at);
    const folders = modes.map((mode) => ({ host: join(dir, "folder"), held: { id: `f-${mode}`, name: mode, paused: false, mode, trusted: true, answersFromWeb: true, undo: false, commands: { engine: "sandbox", reason: "", background: true, network: true }, git: null, place: "", move: "", instructionFiles: [] } }));
    const holder = new Holder({ wire: () => road.wire(), kind, identity, server: { key: (await joinText()).key, address: "s" }, joining: undefined, engine: sandboxSource(() => ({ available: true })), doors: new Doors(join(dir, "doors")), dataDir: join(dir, "data"), abilities: ["commands"], platform: "t", appVersion: "1", log: (l: string) => log.push(l),
      folders: () => folders, carry: async (_f: string, call: { do: string }) => { carried.push(call.do); return true; } } as any); holders.push(holder); void holder.run();
    await expect.poll(() => devicesOf(s).usable(adaId, deviceId)?.connected, { timeout: 10_000 }).toBe(true);
    const device = devicesOf(s).usable(adaId, deviceId); let count = 0;
    for (const folder of modes) for (const mode of modes) for (const conversationId of [null, "some-conversation"]) for (const call of [{ do: "terminal.open", id: "there", hosts: [], cols: 80, rows: 24 }, { do: "port.open", handle: "h1", port: 8000 }] as const) {
      await expect(device?.call(`f-${folder}`, adaId, call, { mode, conversationId, onQuestion: (q) => { if (q) asked.push(call.do); } }), `${kind} ${folder} ${mode} ${call.do}`).rejects.toMatchObject({ problem: "refused" }); count++;
    }
    const doors = existsSync(join(dir, "doors")) ? readdirSync(join(dir, "doors")) : [];
    // That something else is handed on shows that the list means something.
    await device?.call("f-auto-run", adaId, { do: "stop", handle: "h1" }, { mode: "auto-run", conversationId: "some-conversation" });
    console.log(`T15 ${kind}: ${count} refused, asked ${asked.length}, handed on: ${carried.join()}, doors ${doors.length}`); expect(carried).toEqual(["stop"]); expect(asked).toEqual([]); expect(doors).toEqual([]);
  }
}, 60_000);
