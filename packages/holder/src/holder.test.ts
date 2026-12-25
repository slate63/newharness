import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FrameWire } from "@newharness/nethelper";
import type { HeldFolder } from "@newharness/protocol/holder";
import { makeIdentity } from "@newharness/protocol/holder-channel";
import { afterEach, expect, it, vi } from "vitest";
import { Holder, type HolderOptions } from "./holder.ts";
import { Side, wires } from "./made-up.ts";
import { Streams } from "./streams.ts";

const server = makeIdentity(), identity = makeIdentity();
type Place = Parameters<HolderOptions["engine"]["open"]>[0];
type Command = { command: string; place: Place; network: unknown; end: (output?: string) => void; done: boolean };
function engine() {
  const ran: Command[] = [];
  const open = (place: Place) => ({
    longestMs: 1, status: () => ({}), background: () => [], close: async () => {},
    run: async (command: string, { signal, network }: { signal: AbortSignal; network?: false }) => {
      await place.egressSocket();
      return await new Promise((resolve) => {
        const entry: Command = { command, place, network, done: false, end: (output = command) => { entry.done = true; resolve({ exitCode: 0, output, timedOut: false, stopped: signal.aborted }); } };
        ran.push(entry);
        signal.addEventListener("abort", () => entry.end());
        if (command.startsWith("now")) entry.end(command === "now long" ? "é".repeat(300_000) : command);
      });
    },
  });
  return { ran, engine: { open } as unknown as HolderOptions["engine"] };
}
const run = (command: string, more: object = {}) => ({ do: "run", command, environment: {}, timeoutMs: 1000, hosts: [], files: null, ...more });
const held = (more: Partial<HeldFolder> = {}): HeldFolder => ({ id: "f1", name: "Folder", paused: false, mode: "ask", trusted: false, answersFromWeb: true, undo: false, commands: { engine: "sandbox", reason: "", background: true, network: true }, git: null, place: "", move: "", instructionFiles: [], ...more });
const holders: Holder[] = [];
afterEach(async () => { vi.useRealTimers(); for (const h of holders.splice(0)) await h.close(); });
function start(more: Partial<HolderOptions> = {}) {
  const made = engine();
  const dataDir = more.dataDir ?? mkdtempSync(join(tmpdir(), "nh-holder-"));
  let give: ((wire: FrameWire) => void) | undefined; const ready: FrameWire[] = []; const lines: string[] = [];
  const holder = new Holder({ wire: () => new Promise((r) => { const w = ready.shift(); if (w) r(w); else give = r; }), kind: "runner", identity, server: { key: server.key, address: "http://s" }, folders: () => [], engine: made.engine, dataDir, abilities: ["commands"], platform: "t", appVersion: "1", log: (l) => lines.push(l), ...more });
  holders.push(holder);
  const over = holder.run();
  const connect = async (key = server, welcome = true) => { const [a, b] = wires(); const side = new Side(b); if (give) { const g = give; give = undefined; g(a); } else ready.push(a); await side.greet(key, welcome); if (welcome) await expect.poll(() => holder.connected).toBe(true); return side; };
  return { ...made, holder, connect, dataDir, lines, over };
}
it("carries a repeated number out once, refuses a lower one, and says unknown", async () => {
  const { ran, connect } = start(); const s = await connect();
  s.call(5, run("now a")); await expect.poll(() => s.results(5).length).toBe(1);
  s.call(5, run("now a")); await expect.poll(() => s.results(5).length).toBe(2);
  expect(s.results(5)[1]).toEqual(s.results(5)[0]); expect(s.results(5)[0]).toMatchObject({ ok: true, value: { exitCode: 0, output: "now a", stream: null } }); expect(ran.length).toBe(1);
  s.call(4, run("now b")); await expect.poll(() => s.results(4)[0]?.problem).toBe("refused"); expect(ran.length).toBe(1);
  s.call(6, { do: "dance" }); await expect.poll(() => s.results(6)[0]?.problem).toBe("unknown");
  s.call(7, { do: "mirror.clear" }); await expect.poll(() => s.results(7)[0]?.problem).toBe("unknown");
  s.call(8, { do: "run" }); await expect.poll(() => s.results(8)[0]?.problem).toBe("invalid");
  s.channel.send({ type: "ack", folderId: "f1", n: 5 }); s.call(5, run("now a")); await expect.poll(() => s.results(5)[2]?.problem).toBe("refused"); expect(ran.length).toBe(1);
});
it("answers interrupted after it was killed in the middle, also when asked again and again", async () => {
  const first = start(); const s = await first.connect(); s.call(1, run("slow")); await expect.poll(() => first.ran.length).toBe(1);
  // Killed: a second one starts on the same folder while the first never writes a result.
  const second = start({ dataDir: first.dataDir }); const t = await second.connect();
  expect(t.got[0]).toMatchObject({ type: "here", last: { f1: 1 } });
  for (let i = 1; i <= 2; i++) { t.call(1, run("slow")); await expect.poll(() => t.results(1).length).toBe(i); expect(t.results(1)[i - 1]?.problem).toBe("interrupted"); }
  expect(second.ran.length).toBe(0);
});
it("opens no channel to another key", async () => {
  const { connect, lines, holder } = start(); const other = makeIdentity();
  await expect(connect(other, false)).rejects.toThrow(); expect(holder.connected).toBe(false);
  expect(lines).toEqual(["The server at http://s has another key than the one this runner was added to. Nothing was sent."]);
});
it("refuses in a paused folder", async () => {
  const { ran, connect } = start({ folders: () => [{ held: held({ paused: true }), host: "/x" }] }); const s = await connect();
  s.call(1, run("now a")); await expect.poll(() => s.results(1)[0]?.problem).toBe("paused"); expect(ran.length).toBe(0);
});
it("asks when the folder is stricter, and counts only an answer for exactly that", async () => {
  const { ran, connect } = start({ folders: () => [{ held: held(), host: "/x" }] }); const s = await connect();
  s.call(1, run("now a")); await expect.poll(() => s.got.find((m) => m.type === "asking")).toBeTruthy();
  const asking = s.got.find((m) => m.type === "asking"); if (asking?.type !== "asking") throw new Error();
  expect(asking.hash).toBe(createHash("sha256").update(`${asking.title}\n${asking.subject}`).digest("hex"));
  s.channel.send({ type: "answer", folderId: "f1", n: 1, hash: "0".repeat(64), allow: true, feedback: "" }); await new Promise((r) => setTimeout(r, 100)); expect(ran.length).toBe(0);
  s.channel.send({ type: "answer", folderId: "f1", n: 1, hash: asking.hash, allow: true, feedback: "" }); await expect.poll(() => s.results(1)[0]?.ok).toBe(true);
  s.call(2, run("now b")); await expect.poll(() => s.got.filter((m) => m.type === "asking").length).toBe(2); const second = s.got.filter((m) => m.type === "asking")[1]; if (second?.type !== "asking") throw new Error();
  s.channel.send({ type: "answer", folderId: "f1", n: 2, hash: second.hash, allow: false, feedback: "no" }); await expect.poll(() => s.results(2)[0]).toMatchObject({ problem: "refused", message: "no" }); expect(ran.length).toBe(1);
  s.call(3, run("now c"), { mode: "plan" }); await expect.poll(() => s.results(3)[0]?.problem).toBe("refused");
});
it("does not take an answer from the browser where that is off", async () => {
  const { ran, connect } = start({ kind: "desktop", folders: () => [{ held: held({ answersFromWeb: false }), host: "/x" }] }); const s = await connect();
  s.call(1, run("now a")); await expect.poll(() => s.got.find((m) => m.type === "asking")).toMatchObject({ answerable: false }); const a = s.got.find((m) => m.type === "asking"); if (a?.type !== "asking") throw new Error();
  s.channel.send({ type: "answer", folderId: "f1", n: 1, hash: a.hash, allow: true, feedback: "" }); await new Promise((r) => setTimeout(r, 200)); expect(ran.length).toBe(0);
  s.call(1, run("now a"), { folderId: "elsewhere" }); await expect.poll(() => s.got.find((m) => m.type === "result")).toMatchObject({ folderId: "elsewhere", problem: "not-found" });
});
it("runs changing calls one after the other, cancels a waiting and a running one", async () => {
  const { ran, connect } = start(); const s = await connect();
  s.call(1, run("one")); s.call(2, run("two")); s.call(3, run("three")); s.call(1, run("other"), { folderId: "f2" });
  await expect.poll(() => ran.map((r) => r.command)).toEqual(["one", "other"]);
  s.channel.send({ type: "cancel", folderId: "f1", n: 2 }); await expect.poll(() => s.results(2)[0]?.problem).toBe("cancelled");
  s.channel.send({ type: "cancel", folderId: "f1", n: 1 }); await expect.poll(() => s.results(1)[0]?.problem).toBe("cancelled");
  await expect.poll(() => ran.map((r) => r.command)).toEqual(["one", "other", "three"]);
});
it("gives no host and no socket with network: false", async () => {
  const asked: string[][] = [];
  const { ran, connect } = start({ wayOut: { open: async (_k, _f, hosts) => { asked.push([...hosts]); return "/sock"; }, close: async () => {} } }); const s = await connect();
  s.call(1, run("now a", { hosts: ["a.example"], network: false })); await expect.poll(() => s.results(1).length).toBe(1);
  expect(asked).toEqual([]); expect(ran[0]?.place.hosts()).toEqual([]); expect(await ran[0]?.place.egressSocket()).toBeUndefined(); expect(ran[0]?.network).toBe(false);
  s.call(2, run("now b", { hosts: ["a.example"] })); await expect.poll(() => s.results(2).length).toBe(1); expect(asked).toEqual([["a.example"]]);
});
it("goes on after a lost connection, gives the result once asked again, and ends what nobody asks for after 60 seconds", async () => {
  const { ran, connect, holder } = start(); let s = await connect();
  s.call(1, run("one")); s.call(1, run("two"), { folderId: "f2" }); await expect.poll(() => ran.length).toBe(2);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  s.wire.close(); await vi.waitFor(() => { if (holder.connected) throw new Error(); });
  vi.advanceTimersByTime(59_000); expect(ran.map((r) => r.done)).toEqual([false, false]);
  const [a, b] = [connect, 0]; void b; const p = a(); await vi.advanceTimersByTimeAsync(100); vi.useRealTimers(); s = await p;
  s.call(1, run("one")); await new Promise((r) => setTimeout(r, 100)); expect(s.results(1)).toEqual([]);
  ran[0]?.end("done"); await expect.poll(() => s.results(1)).toMatchObject([{ ok: true, value: { output: "done" } }]); expect(ran.length).toBe(2);
});
it("ends a command 60 seconds after the connection was lost", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { ran, connect, holder } = start(); const p = connect(); await vi.advanceTimersByTimeAsync(200); const s = await p;
  s.call(1, run("one")); await vi.waitFor(() => { if (!ran.length) throw new Error(); });
  s.wire.close(); await vi.waitFor(() => { if (holder.connected) throw new Error(); });
  await vi.advanceTimersByTimeAsync(58_000); expect(ran[0]?.done).toBe(false); await vi.advanceTimersByTimeAsync(2_500); expect(ran[0]?.done).toBe(true);
});
it("sends a long output in a stream, anew after a new connection", async () => {
  const { connect } = start(); let s = await connect(); s.call(1, run("now long"));
  for (let i = 0; i < 2; i++) {
    await expect.poll(() => s.got.find((m) => m.type === "end")).toBeTruthy(); const value = s.results(1)[0]?.value as { output: string; stream: number };
    expect(value.output.length).toBe(200_000); expect(value.stream % 2).toBe(1); expect(s.data.get(value.stream)?.toString()).toBe("é".repeat(300_000));
    if (i === 0) { s.wire.close(); s = await connect(); s.call(1, run("now long")); }
  }
});
it("joins once, stops when refused, and tries again after a version that does not fit", async () => {
  const joined: string[] = [];
  const code = makeIdentity().key;
  const { connect, over, lines } = start({ joining: { code, name: "desk", joined: ({ deviceId }) => joined.push(deviceId) } });
  let s = await connect(server, false); await expect.poll(() => s.got[0]).toMatchObject({ type: "join", code, name: "desk" });
  s.channel.send({ type: "refused", why: "newer", message: "" }); await expect.poll(() => s.over).toBe(true);
  s = await connect(server, false); await expect.poll(() => s.got[0]?.type).toBe("join");
  s.channel.send({ type: "joined", deviceId: "d9", server: "S", account: "ada" }); await expect.poll(() => s.got[1]?.type).toBe("here"); expect(joined).toEqual(["d9"]);
  s.channel.send({ type: "refused", why: "removed", message: "" }); expect(await over).toBe("refused"); expect(lines[0]).toBe("The server is older than this runner. Update the server first.");
});
it("keeps the window of a stream, both ways", async () => {
  const sent: unknown[] = []; let bytes = 0;
  const streams = new Streams({ send: (m) => sent.push(m), sendData: (_s, b) => { bytes += b.length; } });
  async function* source() { yield Buffer.alloc(1_000_000); }
  const n = streams.open(); const done = streams.send(n, source()); await new Promise((r) => setTimeout(r, 20)); expect(bytes).toBe(256 * 1024);
  while (bytes < 1_000_000) { streams.credit(n, 100_000); await new Promise((r) => setTimeout(r, 1)); } await done; expect(sent).toEqual([{ type: "end", stream: n }]);
  for (let i = 0; i < 4; i++) streams.data(2, Buffer.alloc(64 * 1024, i)); expect(() => streams.data(2, Buffer.alloc(1))).toThrow(/More came/); expect(() => streams.data(7, Buffer.alloc(1))).toThrow(/nobody opened/);
  const into = new Streams({ send: (m) => sent.push(m), sendData: () => {} }); into.data(4, Buffer.from("ab")); into.data(4, Buffer.from("c")); into.end(4);
  let text = ""; for await (const piece of into.receive(4)) text += Buffer.from(piece).toString(); expect(text).toBe("abc");
  const lost = new Streams({ send: () => {}, sendData: () => {} }); const reading = (async () => { for await (const _ of lost.receive(2)); })(); lost.close(); await expect(reading).rejects.toThrow(/lost/);
});
