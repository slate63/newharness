import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import { Holder, type HolderOptions } from "../../packages/holder/src/holder.ts";
import { readJoinText } from "../../packages/protocol/src/holder.ts";
import { makeIdentity } from "../../packages/protocol/src/holder-channel.ts";
import type { TestServer } from "./server.ts";

// Temporary: a runner in the process of the tests. It goes away again before the change is finished.
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
type Frame = string | Uint8Array;

/** A connection over the server's real port, which can be cut, and counts what comes over it. */
export class Road {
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
    const go = (command: string, environment: Record<string, string> = {}) => spawn("sh", ["-c", command], { cwd: host("/workspace"), detached: true, env: { PATH: process.env.PATH, HOME: "/nonexistent", ...environment, TMPDIR: host("/tmp"), SPILL: host("/spill"), ATTACHMENTS: host("/attachments") } });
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

export async function startRunner(server: TestServer, text: string, name = "desk") {
  const read = readJoinText(text); if (!read) throw new Error("none");
  const { code, key } = read;
  const road = new Road(server.port), seen: Seen[] = [];
  const id = Promise.withResolvers<string>();
  const holder = new Holder({ wire: () => road.wire(), kind: "runner", identity: makeIdentity(), server: { key, address: "http://s" }, joining: { code, name, joined: ({ deviceId }) => id.resolve(deviceId) },
    folders: () => [], engine: shell(seen), dataDir: mkdtempSync(join(tmpdir(), "nh-run-")), abilities: ["commands"], platform: "test", appVersion: "1", log: () => {},
    wayOut: { open: async () => "/sock", close: async () => {} } });
  void holder.run();
  const deviceId = await id.promise;
  while (!holder.connected) await wait(20);
  return { road, holder, deviceId, seen, leave: () => { road.open = false; road.cut(); }, back: () => { road.open = true; } };
}
/** In place of what this machine can do: a built-in shell that only notes what it was asked. */
export function onlyShellHere(server: TestServer): string[] {
  const here: string[] = [];
  const none = { engine: "none", reason: "", background: false, network: false, device: null } as const;
  const status = () => ({ engine: "built-in", reason: "", background: false, network: false, device: null }) as const;
  const open = () => ({ status, longestMs: 1000, background: () => [], close: async () => {}, run: async (command: string) => { here.push(command); return { exitCode: 0, output: `here: ${command}`, timedOut: false, stopped: false }; } }) as never;
  enginesOf(server.core.services).set("sandbox", { status: () => none, open });
  enginesOf(server.core.services).set("built-in", { status, open });
  return here;
}
