import { createHash } from "node:crypto";
import { WebSocket } from "ws";
import { devicesOf } from "../../packages/core/src/devices/devices.ts";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import type { HeldFolder, HolderCall, ToHolder } from "../../packages/protocol/src/holder.ts";
import { type Channel, greetAsHolder, type KeyPair, makeIdentity } from "../../packages/protocol/src/holder-channel.ts";
import type { TestServer } from "./server.ts";

// Temporary: a computer with folders of its own, in the process of the tests. It goes away again before the change is finished.
export const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
export const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
type CallMessage = Extract<ToHolder, { type: "call" }>;
type Said = { value: unknown } | { problem: string; message: string } | { never: true } | { stream: Buffer; value: (stream: number) => unknown };
export const folderOf = (id: string, more: Partial<HeldFolder> = {}): HeldFolder => ({
  id, name: "Papers", paused: false, mode: "accept-edits", trusted: false, answersFromWeb: false, undo: true, commands: { engine: "none", reason: "Commands are off for this folder.", background: false, network: false }, git: null, place: "", move: "", instructionFiles: [], ...more,
});

export class FakeHolder {
  readonly identity: KeyPair = makeIdentity();
  readonly files = new Map<string, string>();
  readonly calls: CallMessage[] = [];
  readonly cancels: number[] = [];
  readonly answers: Extract<ToHolder, { type: "answer" }>[] = [];
  /** Another conversation's call goes on although it was cancelled. */
  ignoresCancel = false;
  /** In place of the usual answer. */
  answer: (call: HolderCall, message: CallMessage) => Said | undefined = () => undefined;
  folders: HeldFolder[] = [];
  #ws: WebSocket | undefined;
  #channel: Channel | undefined;
  #stream = 1;
  readonly #server: TestServer;
  readonly id: string;
  constructor(server: TestServer, userId: string, id: string, name = "MacBook", { kind = "desktop", shared = false } = {}) {
    this.#server = server;
    this.id = id;
    const at = new Date().toISOString();
    server.core.services.db.run("INSERT INTO devices (id, user_id, kind, name, public_key, platform, app_version, abilities, created_at, last_seen_at, shared) VALUES (?, ?, ?, ?, ?, 'macOS', '1', '[]', ?, ?, ?)", id, userId, kind, name, this.identity.key, at, at, shared ? 1 : 0);
  }
  /** Every call but the word of a new turn. */
  get asked(): HolderCall[] { return this.calls.map(({ call }) => call).filter((call) => call.do !== "turn"); }
  did(what: HolderCall["do"]): HolderCall[] { return this.asked.filter((call) => call.do === what); }
  say(message: unknown): void { this.#channel?.send(message); }
  link(...folders: HeldFolder[]): void { this.folders = folders; this.say({ type: "folders", folders }); }
  async connect(): Promise<void> {
    const ws = new WebSocket(`ws://127.0.0.1:${this.#server.port}/api/holder`, { headers: { host: `localhost:${this.#server.port}` } });
    const frames: (string | Uint8Array)[] = []; let give: ((f: string | Uint8Array) => void) | undefined;
    ws.on("message", (bytes: Buffer, isBinary) => { const f = isBinary ? bytes : String(bytes); if (give) { const g = give; give = undefined; g(f); } else frames.push(f); });
    ws.on("error", () => undefined);
    await new Promise((r) => { ws.once("open", r); });
    this.#ws = ws;
    const next = () => { const f = frames.shift(); return f !== undefined ? Promise.resolve(f) : new Promise<string | Uint8Array>((r) => { give = r; }); };
    const { services } = this.#server.core;
    const channel = await greetAsHolder({ send: (f) => ws.send(f), next }, { identity: this.identity, kind: "desktop", joining: false }, devicesOf(services).identity().key);
    this.#channel = channel;
    const welcome = Promise.withResolvers<void>();
    void (async () => { for (;;) { const got = channel.receive(await next() as Uint8Array); if (got && "message" in got) { const message = got.message as ToHolder; if (message.type === "welcome") welcome.resolve(); void this.#take(message); } } })().catch(() => undefined);
    channel.send({ type: "here", appVersion: "1", platform: "macOS", abilities: ["files", "commands"].filter((each) => each !== "files"), folders: this.folders, last: {} });
    await welcome.promise;
    await wait(50);
  }
  /** Says goodbye, so that it counts as away at once. */
  async leave(): Promise<void> { this.say({ type: "bye", why: "quit" }); await wait(30); this.#ws?.terminate(); await wait(80); }
  /** Asks about a call, as the app does. Gives the hash. */
  ask(n: number, title: string, subject: string, more: Record<string, unknown> = {}): string {
    const hash = sha(`${title}\n${subject}`);
    this.say({ type: "asking", folderId: "folder-1", n, why: "mode", title, subject, subjectKind: "diff", hash, answerable: true, ...more });
    return hash;
  }
  closed(n: number, allow = true): void { this.say({ type: "asked", folderId: "folder-1", n, allow, feedback: "", by: "computer" }); }
  done(n: number, value: unknown): void { this.say({ type: "result", folderId: "folder-1", n, ok: true, value }); }
  refuse(n: number, message: string): void { this.say({ type: "result", folderId: "folder-1", n, ok: false, value: null, problem: "refused", message }); }
  drop(): void { this.#ws?.terminate(); }
  async #take(message: ToHolder): Promise<void> {
    if (message.type === "answer") { this.answers.push(message); return; }
    if (message.type === "cancel") { this.cancels.push(message.n); if (this.ignoresCancel) return; this.say({ type: "result", folderId: message.folderId, n: message.n, ok: false, value: null, problem: "cancelled", message: "Stopped." }); return; }
    if (message.type !== "call") return;
    this.calls.push(message);
    const { call, folderId, n } = message;
    const said = this.answer(call, message) ?? this.#usual(call);
    if ("never" in said) return;
    if ("problem" in said) return this.say({ type: "result", folderId, n, ok: false, value: null, ...said });
    if (!("stream" in said)) return this.say({ type: "result", folderId, n, ok: true, value: said.value });
    const stream = this.#stream; this.#stream += 2;
    this.say({ type: "result", folderId, n, ok: true, value: said.value(stream) });
    if (said.stream.length) this.#channel?.sendData(stream, said.stream);
    this.say({ type: "end", stream });
  }
  #usual(call: HolderCall): Said {
    const text = "path" in call && call.path !== undefined ? this.files.get(call.path) : undefined;
    const missing = { problem: "not-found", message: `${"path" in call ? String(call.path) : "It"} does not exist.` };
    const stale = { problem: "changed", message: "It changed." };
    switch (call.do) {
      case "turn": return { value: { place: "", move: "" } };
      case "readText": return text === undefined ? missing : { value: { text, bytes: Buffer.byteLength(text), lines: text.split("\n").length, hash: sha(text) } };
      case "readBytes": return text === undefined ? missing : { stream: Buffer.from(text), value: (stream) => ({ bytes: Buffer.byteLength(text), stream }) };
      case "exists": return { value: text !== undefined };
      case "hash": return { value: text === undefined ? null : sha(text) };
      case "list": return { value: [...this.files].map(([path, each]) => ({ name: path.split("/").at(-1), path, kind: "file", bytes: each.length })) };
      case "search": return { value: { hits: [...this.files.keys()].map((path) => path.replace("/workspace/", "")), more: false } };
      case "writeText": if ((text === undefined ? null : sha(text)) !== call.base) return stale; this.files.set(call.path, call.text); return { value: { created: text === undefined } };
      case "remove": if (text === undefined || sha(text) !== call.base) return stale; this.files.delete(call.path); return { value: null };
      case "move": if (text === undefined || sha(text) !== call.base) return stale; this.files.delete(call.path); this.files.set(call.to, text); return { value: null };
      case "changes": return { value: [{ path: "a.txt", status: "modified", added: 1, removed: 1, binary: false, diff: "@@ -1 +1 @@\n-a\n+b\n" }] };
      case "revert": case "rewind": return { value: null };
      case "run": return { value: { exitCode: 0, timedOut: false, output: `there: ${call.command}`, stream: null } };
      case "start": return { value: { handle: "h1" } };
      case "stop": return { value: true };
      case "background": return { value: [{ handle: "h1", command: "serve", running: true, exitCode: null, startedAt: new Date().toISOString(), endedAt: null, output: "up" }] };
      default: return { problem: "unknown", message: "Not known." };
    }
  }
}
/** In place of what this machine can do: a sandbox that only notes what it was asked. */
export function sandboxHere(server: TestServer): string[] {
  const here: string[] = [];
  const status = () => ({ engine: "sandbox", reason: "", background: true, network: true, device: null }) as const;
  const open = () => ({ status, longestMs: 1000, background: () => [], close: async () => {}, stopBackground: async () => false, run: async (command: string) => { here.push(command); return { exitCode: 0, output: `here: ${command}`, timedOut: false, stopped: false }; }, runInBackground: async (command: string) => { here.push(command); return { handle: "bg1", outputPath: "" }; } }) as never;
  enginesOf(server.core.services).set("sandbox", { status, open });
  return here;
}
