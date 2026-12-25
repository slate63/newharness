import type { FrameWire } from "@newharness/nethelper";
import type { FromHolder } from "@newharness/protocol/holder";
import { type Channel, greetAsServer, type KeyPair } from "@newharness/protocol/holder-channel";

type Frame = string | Uint8Array;
function half(): { put(f: Frame): void; end(): void; next(): Promise<Frame> } {
  const frames: Frame[] = []; let over = false; let ask: { give(f: Frame): void; fail(e: Error): void } | undefined;
  return {
    put: (f) => { if (over) return; if (ask) { const a = ask; ask = undefined; a.give(f); } else frames.push(f); },
    end: () => { over = true; ask?.fail(new Error("closed")); ask = undefined; },
    next: () => { const f = frames.shift(); if (f !== undefined) return Promise.resolve(f); if (over) return Promise.reject(new Error("closed")); return new Promise((give, fail) => { ask = { give, fail }; }); },
  };
}
export function wires(): [FrameWire, FrameWire] {
  const a = half(), b = half();
  const close = () => { a.end(); b.end(); };
  return [{ send: (f) => b.put(f), next: () => a.next(), close }, { send: (f) => a.put(f), next: () => b.next(), close }];
}
/** The server's side of one connection. */
export class Side {
  readonly got: FromHolder[] = [];
  readonly data = new Map<number, Buffer>();
  readonly wire: FrameWire;
  channel!: Channel;
  over = false;
  constructor(wire: FrameWire) { this.wire = wire; }
  async greet(identity: KeyPair, welcome = true): Promise<this> {
    this.channel = (await greetAsServer(this.wire, identity)).channel;
    void this.#read(welcome);
    return this;
  }
  async #read(welcome: boolean): Promise<void> {
    try {
      for (;;) {
        const got = this.channel.receive(await this.wire.next() as Uint8Array);
        if (!got) continue;
        if ("bytes" in got) { this.data.set(got.stream, Buffer.concat([this.data.get(got.stream) ?? Buffer.alloc(0), got.bytes])); this.channel.send({ type: "credit", stream: got.stream, bytes: got.bytes.length }); continue; }
        const message = got.message as FromHolder;
        this.got.push(message);
        if (message.type === "here" && welcome) this.channel.send({ type: "welcome", deviceId: "d1" });
      }
    } catch { this.over = true; }
  }
  call(n: number, call: object, more: object = {}): void { this.channel.send({ type: "call", n, folderId: "f1", ownerId: "u1", conversationId: null, jobId: null, mode: "auto-run", call, ...more }); }
  results(n: number): Extract<FromHolder, { type: "result" }>[] { return this.got.filter((m) => m.type === "result").filter((m) => m.n === n); }
}
