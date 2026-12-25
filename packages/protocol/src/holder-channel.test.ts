import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { type Channel, greetAsHolder, greetAsServer, type KeyPair, keyWords, largestMessage, makeIdentity, type Wire } from "./holder-channel.ts";
import { HolderCall, readJoinText, writeJoinText } from "./holder.ts";

type Frame = string | Uint8Array;
/** Two ends of one connection. `change` sees every frame on its way, with its number among those of its direction, and gives what arrives. */
function wires(change: (from: "holder" | "server", index: number, frame: Frame) => Frame[] = (_from, _index, frame) => [frame]) {
  const make = () => ({ frames: [] as Frame[], waiting: [] as ((frame: Frame) => void)[], sent: 0 });
  const toServer = make(), toHolder = make();
  const end = (from: "holder" | "server", out: ReturnType<typeof make>, inwards: ReturnType<typeof make>): Wire => ({
    send: (frame) => { for (const one of change(from, out.sent++, frame)) { const next = out.waiting.shift(); if (next) next(one); else out.frames.push(one); } },
    next: () => { const frame = inwards.frames.shift(); return frame === undefined ? new Promise((resolve) => { inwards.waiting.push(resolve); }) : Promise.resolve(frame); },
  });
  return { holder: end("holder", toServer, toHolder), server: end("server", toHolder, toServer) };
}
const device = makeIdentity(), home = makeIdentity();
async function connect(change?: Parameters<typeof wires>[0], serverKey = home.key, server: KeyPair = home) {
  const wire = wires(change);
  const never = new Promise<never>((_, reject) => { setTimeout(() => { reject(new Error("nobody answered")); }, 300); });
  const [one, other] = await Promise.all([
    Promise.race([greetAsHolder(wire.holder, { identity: device, kind: "runner", joining: false }, serverKey), never]),
    Promise.race([greetAsServer(wire.server, server), never]),
  ]);
  return { wire, holder: one, server: other.channel, hello: other.hello };
}
const frame = async (wire: Wire): Promise<Uint8Array> => { const next = await wire.next(); if (typeof next === "string") throw new Error("not encrypted"); return next; };
async function message(channel: Channel, wire: Wire): Promise<unknown> {
  for (;;) { const got = channel.receive(await frame(wire)); if (got) return "message" in got ? got.message : got; }
}

it("carries messages and data both ways, in order", async () => {
  const { wire, holder, server, hello } = await connect();
  expect(hello.key).toBe(device.key);
  for (let index = 0; index < 1000; index++) {
    holder.send({ index }); server.send({ back: index });
    expect(await message(server, wire.server)).toEqual({ index });
    expect(await message(holder, wire.holder)).toEqual({ back: index });
  }
  holder.sendData(7, Buffer.from("bytes"));
  expect(await message(server, wire.server)).toEqual({ stream: 7, bytes: Buffer.from("bytes") });
  const large = "x".repeat(3_000_000);
  server.send(large);
  expect(await message(holder, wire.holder)).toBe(large);
  expect(() => { server.send("x".repeat(largestMessage - 1)); }).toThrow("too large");
  server.send("still open");
  expect(await message(holder, wire.holder)).toBe("still open");
});

it("ends a greeting in which anything was changed on the way", async () => {
  const other = makeIdentity().key;
  const fields: [from: "holder" | "server", index: number, field: string, value: unknown][] = [
    ["holder", 0, "version", { major: 1, minor: 1 }], ["holder", 0, "kind", "desktop"], ["holder", 0, "key", other], ["holder", 0, "ephemeral", other], ["holder", 0, "nonce", other], ["holder", 0, "joining", true],
    ["server", 0, "version", { major: 1, minor: 1 }], ["server", 0, "key", other], ["server", 0, "ephemeral", other], ["server", 0, "nonce", other], ["server", 0, "signature", `${"A".repeat(86)}`],
    ["holder", 1, "signature", `${"A".repeat(86)}`], ["holder", 0, "ephemeral", "A".repeat(43)], ["server", 0, "ephemeral", "A".repeat(43)],
  ];
  for (const [from, index, field, value] of fields) {
    await expect(connect((sender, number, sent) => sender === from && number === index ? [JSON.stringify({ ...JSON.parse(String(sent)) as object, [field]: value })] : [sent]), `${from} ${index} ${field}`).rejects.toThrow();
  }
  await expect(connect(undefined, other)).rejects.toThrow("another key");
  await expect(connect((_from, index, sent) => index === 0 ? [`${String(sent)}${" ".repeat(5000)}`] : [sent])).rejects.toThrow("greet");
});

it("refuses a proof that was signed for another connection", async () => {
  let old = "";
  await connect((from, index, sent) => { if (from === "holder" && index === 1) old = String(sent); return [sent]; });
  await expect(connect((from, index, sent) => from === "holder" && index === 1 ? [old] : [sent])).rejects.toThrow("prove");
});

it("ends the connection for a frame that was changed, repeated, left out, moved or turned round", async () => {
  const damage: ((frames: Uint8Array[]) => Uint8Array[])[] = [
    ([first, ...rest]) => [Buffer.from(first ?? []).fill(0, 0, 1), ...rest],
    ([first, ...rest]) => { const last = Buffer.from(first ?? []); last.writeUInt8(last.readUInt8(last.length - 1) ^ 1, last.length - 1); return [last, ...rest]; },
    ([first, second]) => [second, first].filter((one) => one !== undefined),
    ([, second]) => [second].filter((one) => one !== undefined),
    () => [Buffer.alloc(16)], () => [Buffer.alloc(0)], () => [Buffer.alloc(1_100_000)],
  ];
  for (const harm of damage) {
    const { wire, holder, server } = await connect();
    holder.send("one"); holder.send("two");
    const [first] = harm([await frame(wire.server), await frame(wire.server)]);
    expect(() => server.receive(first ?? new Uint8Array())).toThrow();
    holder.send("three");
    const next = await frame(wire.server);
    expect(() => server.receive(next)).toThrow("closed");
  }
  const { wire, holder, server } = await connect();
  holder.send("one");
  const sent = await frame(wire.server);
  expect(() => holder.receive(sent)).toThrow();
  expect(server.receive(sent)).toEqual({ message: "one" });
  expect(() => server.receive(sent)).toThrow();
});

it("makes the same frames as before", async () => {
  type Side = { identity: KeyPair; ephemeral: KeyPair; nonce: string; frames: string[] };
  const vectors = JSON.parse(readFileSync(new URL("../../../tests/fixtures/holder-vectors.json", import.meta.url), "utf8")) as { holder: Side; server: Side; greetings: string[]; words: { key: string; words: string }[]; messages: unknown[] };
  const greetings: string[] = [], seen = { holder: [] as string[], server: [] as string[] };
  const wire = wires((from, _index, sent) => { if (typeof sent === "string") greetings.push(sent); else seen[from].push(Buffer.from(sent).toString("base64url")); return [sent]; });
  const [holder, server] = await Promise.all([
    greetAsHolder(wire.holder, { identity: vectors.holder.identity, kind: "runner", joining: true }, vectors.server.identity.key, vectors.holder),
    greetAsServer(wire.server, vectors.server.identity, vectors.server),
  ]);
  for (const one of vectors.messages) { holder.send(one); server.channel.send(one); }
  expect(greetings).toEqual(vectors.greetings);
  expect(seen).toEqual({ holder: vectors.holder.frames, server: vectors.server.frames });
  for (const { key, words } of vectors.words) expect(keyWords(key)).toBe(words);
});

it("takes only paths, hosts and join texts of the agreed form", () => {
  const takes = (call: unknown): boolean => HolderCall.safeParse(call).success;
  for (const path of ["/workspace", "/workspace/a b/.env", "/workspace/..x/y"]) expect(takes({ do: "exists", path }), path).toBe(true);
  for (const path of ["", "/", "/etc/x", "/workspaces", "/workspace/", "/workspace/../x", "/workspace/./x", "/workspace//x", "/workspace/x/..", `/workspace/${"x".repeat(1000)}`, "/workspace/a\0b"]) expect(takes({ do: "exists", path }), path).toBe(false);
  expect([takes({ do: "port.open", handle: "x".repeat(64), port: 80 }), takes({ do: "port.open", handle: "x".repeat(65), port: 80 })]).toEqual([true, false]);
  const terminal = { do: "terminal.open", id: "t", cols: 80, rows: 24 };
  expect([takes({ ...terminal, hosts: Array(50).fill("a.example") }), takes({ ...terminal, hosts: Array(51).fill("a.example") }), takes({ ...terminal, id: undefined, hosts: [] })]).toEqual([true, false, false]);
  const run = { do: "run", command: "ls", environment: {}, timeoutMs: 1000, hosts: [], files: null }, start = { do: "start", command: "ls", hosts: [] };
  for (const call of [run, start]) expect([takes(call), takes({ ...call, network: false }), takes({ ...call, network: true })]).toEqual([true, true, false]);
  const join = { address: "http://nas.lan:8080", key: home.key, code: device.key, kind: "runner" as const };
  expect(readJoinText(` ${writeJoinText(join)}\n`)).toEqual(join);
  for (const text of ["", "nhj1.", "nhj1.e30", "nhj2.x", writeJoinText(join).slice(0, -4)]) expect(readJoinText(text)).toBeUndefined();
});
