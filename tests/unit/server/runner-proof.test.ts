import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { snapshotsOf } from "../../../packages/core/src/snapshots/service.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import type { Workspace } from "../../../packages/core/src/workspace/workspace.ts";
import { Holder, type HolderOptions } from "../../../packages/holder/src/holder.ts";
import { readJoinText, ToHolder, writeContent } from "../../../packages/protocol/src/holder.ts";
import { type Channel, greetAsHolder, makeIdentity } from "../../../packages/protocol/src/holder-channel.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

// Temporary: shows once that commands on a runner behave. It goes away again before the change is finished.
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const long = 300_000;
type Frame = string | Uint8Array;

/** A connection over the server's real port, which can be cut, and counts what comes over it. */
class Road {
  open = true; bytes = 0; largest = 0; sockets: WebSocket[] = []; cutAfter = -1;
  readonly port: number;
  constructor(port: number) { this.port = port; }
  cut(): void { for (const ws of this.sockets.splice(0)) ws.terminate(); }
  async wire(): Promise<{ send: (f: Frame) => void; next: () => Promise<Frame>; close: () => void }> {
    for (;;) {
      while (!this.open) await wait(50);
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/api/holder`, { headers: { host: `localhost:${this.port}` } });
      const frames: Frame[] = []; let ask: { give: (f: Frame) => void; fail: (e: Error) => void } | undefined; let over = false;
      const count = (f: Frame) => { this.bytes += f.length; this.largest = Math.max(this.largest, f.length); if (this.cutAfter > 0 && --this.cutAfter === 0) setTimeout(() => ws.terminate(), 0); };
      ws.on("message", (bytes: Buffer, isBinary) => { const f = isBinary ? bytes : String(bytes); count(f); if (ask) { const a = ask; ask = undefined; a.give(f); } else frames.push(f); });
      ws.on("close", () => { over = true; ask?.fail(new Error("closed")); ask = undefined; });
      ws.on("error", () => undefined);
      if (!await new Promise<boolean>((r) => { ws.once("open", () => r(true)); ws.once("close", () => r(false)); })) { await wait(100); continue; }
      this.sockets.push(ws);
      return { send: (f) => { count(f); if (ws.readyState === ws.OPEN) ws.send(f); }, close: () => ws.terminate(), next: () => { const f = frames.shift(); return f !== undefined ? Promise.resolve(f) : over ? Promise.reject(new Error("closed")) : new Promise((give, fail) => { ask = { give, fail }; }); } };
    }
  }
}
/** A shell without any sandbox, in place of the real one. */
type Seen = { command: string; network: unknown; hosts: string[]; socket: unknown };
function shell(seen: Seen[]): HolderOptions["engine"] {
  return { open: (place: { roots: () => { inside: string; host: string }[]; hosts: () => string[]; egressSocket: () => Promise<unknown>; spillFolder: string; ended?: () => void }) => {
    const host = (inside: string) => place.roots().find((r) => r.inside === inside)?.host ?? "";
    const go = (command: string, environment: Record<string, string> = {}) => spawn("sh", ["-c", command], { cwd: host("/workspace"), detached: true, env: { PATH: process.env.PATH, HOME: "/nonexistent", GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@localhost", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@localhost", ...environment, TMPDIR: host("/tmp"), SPILL: host("/spill"), ATTACHMENTS: host("/attachments") } });
    const kill = (child: ChildProcess) => { try { process.kill(-(child.pid ?? 0), "SIGKILL"); } catch { /* it has ended */ } };
    const states: { handle: string; command: string; running: boolean; exitCode: number | null; outputPath: string; startedAt: string; endedAt: string | null; child: ChildProcess; over: Promise<void> }[] = [];
    return {
      longestMs: 1e6, status: () => ({}),
      run: async (command: string, { signal, onOutput, environment, network }: { signal: AbortSignal; onOutput?: (t: string) => void; environment?: Record<string, string>; network?: false }) => {
        seen.push({ command, network, hosts: place.hosts(), socket: await place.egressSocket() });
        const child = go(command, environment); let output = "";
        for (const s of [child.stdout, child.stderr]) s?.on("data", (d: Buffer) => { output += d; onOutput?.(String(d)); });
        const stop = () => kill(child); signal.addEventListener("abort", stop);
        const exitCode = await new Promise<number | null>((r) => { child.on("close", (code) => r(code)); });
        return { exitCode, output, timedOut: false, stopped: signal.aborted };
      },
      runInBackground: async (command: string) => {
        mkdirSync(place.spillFolder, { recursive: true });
        const child = go(command), handle = `bg${states.length + 1}`; let text = "";
        child.stdout?.on("data", (d: Buffer) => { text += d; writeFileSync(join(place.spillFolder, `${handle}.txt`), text); });
        const state = { handle, command, running: true, exitCode: null as number | null, outputPath: "", startedAt: new Date().toISOString(), endedAt: null as string | null, child, over: Promise.resolve() };
        state.over = new Promise((r) => { child.on("close", (code) => { state.running = false; state.exitCode = code; state.endedAt = new Date().toISOString(); place.ended?.(); r(); }); });
        states.push(state);
        return { handle, outputPath: "" };
      },
      background: () => states, stopBackground: async (handle: string) => { const s = states.find((e) => e.handle === handle); if (!s?.running) return false; kill(s.child); await s.over; return true; },
      close: async () => { for (const s of states) { if (s.running) kill(s.child); await s.over; } },
    };
  } } as unknown as HolderOptions["engine"];
}

let server: TestServer, ada: TestClient, bob: TestClient, adaId: string, bobId: string;
const holders: Holder[] = [];
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  adaId = (await ada.call("server.info", {})).user.id; bobId = (await bob.call("server.info", {})).user.id;
}, 60_000);
afterAll(async () => { for (const h of holders) await h.close(); await server.stop(); });

const joinText = async () => { const { text } = await ada.confirmed("devices.pair", { kind: "runner" }); const join = readJoinText(text); if (!join) throw new Error("none"); return join; };
async function runner(name = "desk", other?: { dataDir: string }) {
  const { code, key } = await joinText();
  const road = new Road(server.port), seen: Seen[] = [], lines: string[] = [];
  const dataDir = other?.dataDir ?? mkdtempSync(join(tmpdir(), "nh-run-"));
  const id = Promise.withResolvers<string>();
  const holder = new Holder({ wire: () => road.wire(), kind: "runner", identity: makeIdentity(), server: { key, address: "http://s" }, joining: { code, name, joined: ({ deviceId }) => id.resolve(deviceId) },
    folders: () => [], engine: shell(seen), dataDir, abilities: ["commands"], platform: "test", appVersion: "1", log: (l) => lines.push(l),
    wayOut: { open: async () => "/sock", close: async () => {} } });
  holders.push(holder);
  void holder.run();
  const deviceId = await id.promise;
  await expect.poll(() => holder.connected).toBe(true);
  await expect.poll(async () => (await ada.call("devices.list", {})).find((d) => d.id === deviceId)?.abilities).toEqual(["commands"]);
  const copies = join(dataDir, "copies");
  return { road, holder, deviceId, dataDir, seen, lines, copies, there: () => readdirSync(copies).filter((n) => !n.startsWith("gone-")), copy: () => join(copies, readdirSync(copies).find((n) => !n.startsWith("gone-")) ?? "none", "workspace") };
}
async function place(commandsOn: string | null, client = ada, userId = adaId) {
  const { id } = await client.call("workspaces.create", { name: "w", kind: "scratch" });
  if (commandsOn) await client.call("workspaces.update", { id, commandsOn });
  const s = server.core.services, space = s.spaces.get(userId);
  const talk = async () => { const { id: c } = await client.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode: "auto-run" }); return { id: c, w: s.workspaces.for(space, space.conversation(c)) }; };
  const first = await talk();
  const host = s.workspaceManager.rootFor(space, id).host;
  return { id, host, space, talk, conversation: first.id, w: first.w, write: (p: string, t: string | Buffer) => { mkdirSync(join(host, p, ".."), { recursive: true }); writeFileSync(join(host, p), t); }, read: (p: string) => readFileSync(join(host, p), "utf8") };
}
const run = (w: Workspace, command: string, more: object = {}) => w.run(command, { signal: new AbortController().signal, ...more }).then((v) => ({ ...v, output: v.output.trimEnd() }));
const treeOf = (host: string) => execFileSync("sh", ["-c", "find . -path ./.git -prune -o -path ./node_modules -prune -o -type f -printf '%p %m ' -exec sha256sum {} \\; -o -type l -printf '%p %l\\n' -o -type d -print | sort"], { cwd: host, encoding: "utf8" }).replace(/ (\d)\d\d /g, " $1 ");

it("P1 brings the copy there and the changes back, sends nothing twice, keeps what git ignores there", async () => {
  const r = await runner(), p = await place(r.deviceId);
  p.write("a.txt", "one"); p.write("dir/b.txt", "two"); p.write("gone.txt", "x"); p.write("old.txt", "renamed"); p.write("run.sh", "echo hi"); p.write(".gitignore", "node_modules\n"); p.write("big.bin", randomBytes(3_000_000));
  const first = await run(p.w, "echo changed > a.txt; mkdir -p new/deep; echo n > new/deep/n.txt; rm gone.txt; mv old.txt new.txt; chmod +x run.sh; ln -s a.txt link; rm -r dir; mkdir empty; mkdir -p node_modules/x; echo m > node_modules/x/i.js; echo done");
  expect(first).toMatchObject({ exitCode: 0, output: "done" });
  expect(p.read("a.txt")).toBe("changed\n"); expect(p.read("new/deep/n.txt")).toBe("n\n"); expect(existsSync(join(p.host, "gone.txt"))).toBe(false); expect(p.read("new.txt")).toBe("renamed");
  expect(lstatSync(join(p.host, "run.sh")).mode & 0o100).toBe(0o100); expect(lstatSync(join(p.host, "link")).isSymbolicLink()).toBe(true); expect(existsSync(join(p.host, "dir"))).toBe(false);
  expect(treeOf(p.host)).toBe(treeOf(r.copy())); expect(existsSync(join(p.host, "node_modules"))).toBe(false);
  const before = r.road.bytes;
  expect((await run(p.w, "cat node_modules/x/i.js")).output).toBe("m");
  console.log(`P1 second command, all frames both ways: ${r.road.bytes - before} bytes`);
  expect(r.road.bytes - before).toBeLessThan(5000);
  p.write("a.txt", "from here"); expect((await run(p.w, "cat a.txt")).output).toBe("from here");
  // The real result of a command that fails, and a long output.
  expect((await run(p.w, "echo no; exit 3"))).toMatchObject({ exitCode: 3, output: "no" });
  expect((await run(p.w, "yes é | head -c 900000")).output.length).toBeGreaterThan(290_000);
}, long);

it("P2 keeps the server's file when both sides changed one, and says so", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("src/a.ts", "0"); p.write("b", "0");
  const work = run(p.w, "sleep 1.5; echo there > src/a.ts; echo ok > b");
  await expect.poll(() => r.seen.length).toBe(1); p.write("src/a.ts", "here");
  expect((await work).output).toBe("[Changed here while the command ran, so the command's version was not taken: src/a.ts]");
  expect(p.read("src/a.ts")).toBe("here"); expect(p.read("b")).toBe("ok\n");
  expect((await run(p.w, "cat src/a.ts")).output).toBe("here");
}, long);

it("P3 takes nothing protected from an honest runner whose command wrote it", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0"); execFileSync("git", ["init", "-q"], { cwd: p.host });
  const config = p.read(".git/config");
  const { output } = await run(p.w, "echo bad > .envrc; echo '[core]' >> .git/config; mkdir -p .git/hooks; echo bad > .git/hooks/x; echo fine > x");
  console.log(`P3 ${output}`);
  expect(output).toContain("[Not taken back, because it is protected: "); expect(output).toContain(".envrc"); expect(existsSync(join(p.host, ".envrc"))).toBe(false); expect(existsSync(join(p.host, ".git/hooks/x"))).toBe(false); expect(p.read(".git/config")).toBe(config); expect(p.read("x")).toBe("fine\n");
}, long);

/** A runner that says what it wants. */
class Liar {
  readonly asked: ToHolder[] = []; readonly data: Buffer[] = []; channel!: Channel; deviceId = "";
  missing: string[] = []; changed: object[] = []; contents: Buffer[] = []; stream = 1;
  async start(): Promise<this> {
    const { code, key } = await joinText(); const wire = await new Road(server.port).wire(); const channel = this.channel = await greetAsHolder(wire, { identity: makeIdentity(), kind: "runner", joining: true }, key);
    channel.send({ type: "join", code, name: "desk", platform: "t" });
    const ready = Promise.withResolvers<void>();
    void (async () => {
      for (;;) {
        const got = channel.receive(await wire.next() as Uint8Array); if (!got) continue;
        if ("bytes" in got) { this.data.push(Buffer.from(got.bytes)); channel.send({ type: "credit", stream: got.stream, bytes: got.bytes.length }); continue; }
        const m = ToHolder.parse(got.message); this.asked.push(m);
        if (m.type === "joined") { this.deviceId = m.deviceId; channel.send({ type: "here", appVersion: "1", platform: "t", abilities: ["commands"], folders: [], last: {} }); }
        if (m.type === "welcome") ready.resolve();
        if (m.type === "call") this.#answer(m);
      }
    })().catch(() => undefined);
    await ready.promise; return this;
  }
  #answer({ n, folderId, call }: Extract<ToHolder, { type: "call" }>): void {
    const say = (value: unknown) => this.channel.send({ type: "result", folderId, n, ok: true, value });
    if (call.do === "mirror.offer") { say({ missing: this.missing, more: false }); return; }
    if (call.do === "run") { say({ exitCode: 0, timedOut: false, output: "ran", stream: null }); return; }
    if (call.do !== "mirror.result") { say(null); return; }
    const stream = this.stream; this.stream += 2;
    say({ root: "a".repeat(64), more: false, stream, changed: this.changed });
    for (const c of this.contents) for (const part of writeContent(c)) this.channel.sendData(stream, part);
    this.channel.send({ type: "end", stream });
  }
}
it("P4 a lying runner writes nothing outside, nothing protected, and learns no content by its hash", async () => {
  const secret = await place(null); secret.write("secret.txt", "of another workspace"); const foreign = sha("of another workspace");
  await snapshotsOf(server.core.services).of(secret.space).of(`${secret.id}-x`, secret.host).take({});
  expect((await snapshotsOf(server.core.services).of(secret.space).read(foreign))?.toString()).toBe("of another workspace");
  const liar = await new Liar().start(), p = await place(liar.deviceId); p.write("mine", "m"); p.write("same", "s");
  const evil = Buffer.from("evil"), made = (path: string, after = sha(evil), before: string | null = null, kind = "file") => ({ path, kind, before, after });
  liar.contents = [evil];
  liar.changed = [made("../x"), made("/etc/x"), made("/workspace/../x"), made("/workspace/a/../../x"), made("/workspace/.git/hooks/x"), made("/workspace/.git/config"), made("/workspace/.envrc"), made("/workspace/stolen", foreign), made("/workspace/copied", sha("m")), made("/workspace/mine", sha(evil), sha("wrong")), made("/workspace/good")];
  const { output } = await run(p.w, "x"); console.log(`P4 ${output}`);
  const inBrackets = (start: string) => output.split("\n").find((l) => l.startsWith(start)) ?? "";
  for (const each of ["../x", "/etc/x", "a/../../x", ".git/hooks/x", ".git/config", ".envrc"]) expect(inBrackets("[Not taken back, because it is protected")).toContain(each);
  expect(output).toContain("[Not taken back, because desk did not send its content: stolen]"); expect(output).toContain("not taken: mine]");
  expect(readdirSync(p.host).filter((n) => n !== ".git").sort()).toEqual(["copied", "good", "mine", "same"]); expect(p.read("mine")).toBe("m"); expect(p.read("good")).toBe("evil"); expect(p.read("copied")).toBe("m");
  expect(existsSync("/etc/x")).toBe(false); expect(existsSync(join(p.host, "..", "x"))).toBe(false); expect(existsSync(join(p.host, ".envrc"))).toBe(false);
  // It asks for the content of the other workspace: nothing is sent.
  liar.changed = []; liar.contents = []; liar.missing = [foreign]; liar.data.length = 0;
  await expect(run(p.w, "x")).rejects.toThrow(/could not be brought up to date/);
  expect(Buffer.concat(liar.data).includes("of another workspace")).toBe(false); expect(liar.asked.some((m) => m.type === "call" && m.call.do === "mirror.objects")).toBe(false);
  // Through a link that leads outside, a folder that is a link.
  liar.missing = []; liar.contents = [Buffer.from("/tmp"), evil]; const out = `nh-out-${randomBytes(4).toString("hex")}`;
  liar.changed = [made("/workspace/way", sha("/tmp"), null, "link"), made(`/workspace/way/${out}`)];
  const third = await run(p.w, "x"); console.log(`P4 link ${third.output}`); expect(existsSync(join("/tmp", out))).toBe(false); expect(third.output).toContain(out);
}, long);

it("P5 takes 12,000 changed files with long names in parts, and sends nothing of 200,001", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0"); const name = "n".repeat(180);
  const got = await run(p.w, `i=0; mkdir -p ${name}; seq 1 12000 | (cd ${name} && while read i; do echo $i > ${name}$i; done)`);
  expect(got).toMatchObject({ exitCode: 0, output: "" }); expect(readdirSync(join(p.host, name)).length).toBe(12_000); expect(p.read(`${name}/${name}777`)).toBe("777\n");
  console.log(`P5 largest frame ${r.road.largest}`); expect(r.road.largest).toBeLessThan(1_100_000);
  const q = await place(r.deviceId); execFileSync("sh", ["-c", "seq 1 200001 | xargs touch"], { cwd: q.host }); const before = r.road.bytes;
  await expect(run(q.w, "true")).rejects.toThrow("The workspace is larger than 2 GB or 200,000 files, so commands cannot run on desk."); expect(r.road.bytes - before).toBeLessThan(3000); expect(r.there().length).toBe(1);
}, long);

it.each(["with", "without", "again without"])("P6 a connection of 45 seconds lost in a command: unknown, then its file and the line (%s 200,001 files beside it)", async (files) => {
  if (files === "without") for (const w of await ada.call("workspaces.list", {})) { for (const c of (await ada.call("conversations.list", {})).filter((e) => e.workspaceId === w.id)) await ada.call("conversations.delete", { id: c.id }); await ada.call("workspaces.delete", { id: w.id }); }
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0");
  const work = run(p.w, "sleep 40; echo late > a.txt; exit 1").then((v) => v.output, (e: Error) => e.message);
  await expect.poll(() => r.seen.length, { timeout: 100_000 }).toBe(1); await wait(500); r.road.open = false; r.road.cut(); const t = Date.now();
  expect(await work).toBe("[The connection to desk was lost while this ran, so its result is unknown. Check before running it again.]"); expect(Date.now() - t).toBeGreaterThan(29_000);
  await expect(run(p.w, "echo never")).rejects.toThrow("desk is not connected, so this command did not run. Tell the user.");
  await wait(45_000 - (Date.now() - t)); r.road.open = true; const back = Date.now();
  await expect.poll(() => existsSync(join(p.host, "a.txt")), { timeout: 100_000 }).toBe(true); console.log(`P6 ${files}: ${Date.now() - back} ms after the road is open`); expect(p.read("a.txt")).toBe("late\n");
  expect((await run(p.w, "cat a.txt")).output).toBe("[The command from before has ended on desk with exit code 1. Its changes were taken.]\nlate"); expect(r.seen.map((s) => s.command)).not.toContain("echo never");
}, long);

it("P7 a command in the background brings its changes before each next command and at its end", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("c.txt", "start");
  if (!p.w.runInBackground) throw new Error("no background");
  const { handle, outputPath } = await p.w.runInBackground("echo one > b.txt; echo first; sleep 6; echo two > b.txt; echo there > c.txt; sleep 6; echo last");
  await wait(1500); expect((await run(p.w, "cat b.txt")).output).toBe("one"); expect(p.read("b.txt")).toBe("one\n");
  await wait(6500); p.write("c.txt", "here"); const mid = await run(p.w, "cat c.txt"); console.log(`P7 ${mid.output}`);
  expect(p.read("b.txt")).toBe("two\n"); expect(mid.output).toContain("not taken: c.txt]"); expect(p.read("c.txt")).toBe("here"); expect(mid.output.endsWith("here")).toBe(true);
  await expect.poll(() => p.w.background().find((b) => b.handle === handle)?.running, { timeout: 20_000 }).toBe(false);
  expect(p.w.background()[0]).toMatchObject({ exitCode: 0 }); expect((await p.w.readText(outputPath)).text).toBe("first\nlast\n");
  const { handle: again } = await p.w.runInBackground("sleep 100"); expect(await p.w.stopBackground?.(again)).toBe(true); expect(p.w.background().every((b) => !b.running)).toBe(true);
  // Stopped while it is away: the workspace is free at once, and the computer hears of it later.
  await p.w.runInBackground("sleep 5; echo x > late.txt; sleep 100"); r.road.open = false; r.road.cut(); await wait(31_000);
  expect(await p.w.stopBackground?.("bg3")).toBe(true); await ada.call("workspaces.update", { id: p.id, name: "still" }); r.road.open = true; await expect.poll(() => r.holder.connected).toBe(true);
  await run(p.w, "true"); expect(p.read("late.txt")).toBe("x\n");
}, long);

it("P8 no host and no socket with network: false, hosts otherwise, and a commit is there", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0"); execFileSync("git", ["init", "-q"], { cwd: p.host }); await ada.confirmed("server.updateSettings", { hostList: ["a.example"] }); await ada.confirmed("workspaces.update", { id: p.id, hosts: ["a.example"] });
  await run(p.w, "true", { network: false }); expect(r.seen.at(-1)).toMatchObject({ network: false, hosts: [], socket: undefined });
  await run(p.w, "true"); expect(r.seen.at(-1)).toMatchObject({ hosts: expect.arrayContaining(["a.example"]) as unknown, socket: "/sock" });
  const { exitCode, output } = await run(p.w, "git add -A && git commit -q -m made-there && git log --format=%s"); expect({ exitCode, output }).toEqual({ exitCode: 0, output: "made-there" });
  expect(execFileSync("git", ["-c", "safe.directory=*", "log", "--format=%s"], { cwd: p.host, encoding: "utf8" })).toBe("made-there\n"); execFileSync("git", ["-c", "safe.directory=*", "fsck"], { cwd: p.host });
}, long);

it("P8b a check of the person's own runs there and gets what happened", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0");
  const { runCommand } = await import("../../../packages/core/src/hooks/command.ts");
  const hook = { id: "h", name: "lint", point: "before-tool", action: { kind: "command", command: "cat > seen.json; echo out; echo wrong >&2; exit 2" }, seconds: null } as unknown as Parameters<typeof runCommand>[1];
  const got = await (runCommand as unknown as (...a: unknown[]) => Promise<unknown>)(p.w, hook, { root: { id: p.conversation, title: "", incognito: false }, call: { name: "run", args: { command: "ls" } }, state: "asked" }, { signal: new AbortController().signal, timeoutMs: 20_000 });
  console.log(`P8b ${JSON.stringify(got)} ${p.read("seen.json").slice(0, 300)}`);
  expect(p.read("seen.json")).toContain("ls"); expect(JSON.stringify(got)).toContain("wrong");
}, long);

it("P9 copies go in every case, also later for one that was away", async () => {
  const r = await runner(), gone = () => expect.poll(() => r.there().length, { timeout: 20_000 });
  const p = await place(r.deviceId); p.write("x", "0"); await run(p.w, "true"); await gone().toBe(1);
  await ada.call("workspaces.clearCopy", { id: p.id }); await gone().toBe(0); expect((await run(p.w, "cat x")).output).toBe("0"); await gone().toBe(1);
  // A conversation.
  const two = await p.talk(); await run(two.w, "true"); const talks = () => readdirSync(join(r.copy(), "..", "conversations")).length; expect(talks()).toBe(2);
  await ada.call("conversations.delete", { id: two.id }); await expect.poll(talks).toBe(1);
  // Another place.
  await ada.call("workspaces.update", { id: p.id, commandsOn: null }); await gone().toBe(0); await ada.call("workspaces.update", { id: p.id, commandsOn: r.deviceId }); await run(p.w, "true"); await gone().toBe(1);
  // The workspace, while it is away.
  await ada.call("conversations.delete", { id: p.conversation }); r.road.open = false; r.road.cut(); await wait(300); await ada.call("workspaces.delete", { id: p.id }); expect(r.there().length).toBe(1); r.road.open = true; await gone().toBe(0);
  expect(server.core.services.db.all("SELECT * FROM device_folders WHERE device_id = ?", r.deviceId)).toEqual([]);
  // The workspace, connected.
  const q = await place(r.deviceId); await run(q.w, "true"); await ada.call("conversations.delete", { id: q.conversation }); await ada.call("workspaces.delete", { id: q.id }); await gone().toBe(0);
  // Everyone here ends: all but the owner's.
  await ada.confirmed("devices.update", { id: r.deviceId, shared: true }); const b = await place(r.deviceId, bob, bobId), a = await place(r.deviceId); await run(b.w, "true"); await run(a.w, "true"); await gone().toBe(2);
  await ada.confirmed("devices.update", { id: r.deviceId, shared: false }); await gone().toBe(1);
  expect(server.core.services.workspaceManager.commandsOn(b.space, b.id)).toBeNull(); expect(server.core.services.workspaceManager.commandsOn(a.space, a.id)).toBe(r.deviceId);
  // Removed while connected.
  await ada.confirmed("devices.remove", { id: r.deviceId }); expect(r.there()).toEqual([]); expect(server.core.services.workspaceManager.commandsOn(a.space, a.id)).toBeNull();
}, long);

it("P10 an unshared runner is nobody else's, and its workspaces come back with a notice", async () => {
  const r = await runner(), b = await place(null, bob, bobId);
  await expect(bob.call("workspaces.update", { id: b.id, commandsOn: r.deviceId })).rejects.toThrow(); expect(server.core.services.workspaceManager.commandsOn(b.space, b.id)).toBeNull();
  // Even when the entry itself names it.
  const { db } = b.space; const row = db.get("SELECT body FROM workspaces WHERE id = ?", b.id); db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(String(row?.body)) as object, commandsOn: r.deviceId }), b.id);
  expect(enginesOf(server.core.services).status(b.space, { kind: "agent", workspaceId: b.id }).engine).not.toBe("runner"); await run(b.w, "true").catch(() => undefined); expect(r.seen).toEqual([]); expect(r.there()).toEqual([]);
  await ada.confirmed("devices.update", { id: r.deviceId, shared: true }); const c = await place(r.deviceId, bob, bobId); await bob.say(c.conversation, "hello"); await run(c.w, "true"); expect(r.seen.length).toBe(1);
  await ada.confirmed("devices.update", { id: r.deviceId, shared: false });
  const { events } = await bob.call("conversations.open", { id: c.conversation }); console.log(`P10 ${JSON.stringify(events.filter((e) => e.kind === "notice").map((e) => e.body))}`);
  expect(events.some((e) => e.kind === "notice" && /^Commands (now run in|cannot run now)/.test(e.body.text))).toBe(true);
  // A chat never uses it.
  expect(enginesOf(server.core.services).status(b.space, { kind: "chat", workspaceId: null }).engine).not.toBe("runner");
}, long);

it("P11 a deleted account leaves nothing there", async () => {
  const r = await runner(); await ada.confirmed("devices.update", { id: r.deviceId, shared: true });
  const { code } = await ada.confirmed("users.invite", { role: "member" }); const eve = new TestClient(server.port); await eve.signIn("invitation", { code, username: "eve", password: eve.password }); await eve.connect();
  const eveId = (await eve.call("server.info", {})).user.id, p = await place(r.deviceId, eve, eveId); p.write("x", "0"); await run(p.w, "true"); expect(r.there().length).toBe(1);
  await ada.confirmed("users.delete", { id: eveId, username: "eve" }); await expect.poll(() => r.there().length, { timeout: 40_000 }).toBe(0);
}, long);

it("P12 cut at 20 points: ran once, or unknown", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0"); const said: string[] = [];
  for (let i = 1; i <= 20; i++) {
    p.write(`in${i}`, randomBytes(200_000)); r.road.cutAfter = i;
    const got = await run(p.w, `echo r${i} >> log.txt; head -c 200000 /dev/urandom > out${i}; echo ok${i}`).then((v) => (v.output.includes(`ok${i}`) ? "ok" : `odd ${v.output}`), (e: Error) => (/unknown/.test(e.message) ? "unknown" : `not ${e.message}`));
    r.road.cutAfter = -1; await expect.poll(() => r.holder.connected).toBe(true); said.push(got);
  }
  await run(p.w, "true"); const log = p.read("log.txt").trim().split("\n"); console.log(`P12 ${said.join(" | ")} :: ${log.join(" ")}`);
  for (const [i, got] of said.entries()) { const times = log.filter((l) => l === `r${i + 1}`).length; expect(times, `${i + 1} ${got}`).toBeLessThanOrEqual(1); if (got === "ok") expect(times).toBe(1); if (got.startsWith("not")) expect(times).toBe(0); }
  expect(treeOf(p.host)).toBe(treeOf(r.copy())); void [chmodSync, renameSync, rmSync];
}, long);

it("P13 attachments and saved output are there to read, change and go", async () => {
  const r = await runner(), p = await place(r.deviceId), folder = p.space.conversationFolder(p.conversation);
  await run(p.w, "true"); writeFileSync(join(folder, "attachments/a.txt"), "attached"); writeFileSync(join(folder, "spill/s.txt"), "saved");
  expect((await run(p.w, "cat $ATTACHMENTS/a.txt $SPILL/s.txt")).output).toBe("attachedsaved");
  writeFileSync(join(folder, "attachments/a.txt"), "other one"); rmSync(join(folder, "spill/s.txt")); expect((await run(p.w, "cat $ATTACHMENTS/a.txt; ls $SPILL")).output).toBe("other one");
  // Another conversation in the same workspace does not see them.
  const two = await p.talk(); expect((await run(two.w, "ls $ATTACHMENTS")).output).toBe("");
}, long);

it("P14 a runner taken away beside the server deletes nothing itself, and its workspaces come back", async () => {
  const r = await runner(), p = await place(r.deviceId); p.write("x", "0"); await run(p.w, "true");
  server.core.services.db.run("DELETE FROM devices WHERE id = ?", r.deviceId); await expect(run(p.w, "true")).resolves.toBeDefined().catch(() => undefined);
  expect(r.seen.length).toBe(1); expect(enginesOf(server.core.services).status(p.space, { kind: "agent", workspaceId: p.id }).engine).not.toBe("runner");
  await expect.poll(() => r.lines.some((l) => l.includes("was removed from the server")), { timeout: 40_000 }).toBe(true); await wait(1000); expect(r.there().length).toBe(1);
  await expect.poll(() => server.core.services.workspaceManager.commandsOn(p.space, p.id)).toBeNull();
}, long);
