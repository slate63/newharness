import { existsSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { dropSecondFactor } from "../../../packages/core/src/index.ts";
import { HolderError } from "../../../packages/core/src/devices/calls.ts";
import { devicesOf } from "../../../packages/core/src/devices/devices.ts";
import { holderVersion, readJoinText, ToHolder } from "../../../packages/protocol/src/holder.ts";
import { type Channel, greetAsHolder, type KeyPair, keyWords, makeIdentity, type Wire } from "../../../packages/protocol/src/holder-channel.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

// Temporary: shows once that joining and calls behave. It goes away again before the change is finished.
const wait = (ms: number) => new Promise((r) => { setTimeout(r, ms); });

class Fake {
  readonly got: ToHolder[] = [];
  readonly data = new Map<number, Buffer>();
  ws!: WebSocket;
  channel!: Channel;
  closed = false;
  status = 0;
  async open(port: number, identity: KeyPair, serverKey: string, joining: boolean, { headers = {}, version }: { headers?: Record<string, string>; version?: number } = {}): Promise<this> {
    const ws = (this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/holder`, { headers: { host: `localhost:${port}`, ...headers } }));
    const frames: (string | Uint8Array)[] = [];
    let next: ((frame: string | Uint8Array) => void) | undefined;
    ws.on("message", (bytes: Buffer, isBinary) => { const frame = isBinary ? bytes : String(bytes); if (next) { next(frame); next = undefined; } else frames.push(frame); });
    ws.on("close", () => { this.closed = true; });
    ws.on("unexpected-response", (_request, response) => { this.status = response.statusCode ?? 0; });
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.on("error", reject); ws.once("unexpected-response", () => reject(new Error("refused"))); });
    let first = true;
    const wire: Wire = {
      send: (frame) => { ws.send(first && version !== undefined ? String(frame).replace(`"major":${holderVersion.major}`, `"major":${version}`) : frame); first = false; },
      next: () => { const frame = frames.shift(); return frame === undefined ? new Promise((resolve) => { next = resolve; }) : Promise.resolve(frame); },
    };
    if (version !== undefined) { await greetAsHolder(wire, { identity, kind: "runner", joining }, serverKey).catch(() => undefined); return this; }
    this.channel = await greetAsHolder(wire, { identity, kind: "runner", joining }, serverKey);
    void (async () => {
      for (;;) {
        const read = this.channel.receive(await wire.next() as Uint8Array);
        if (!read) continue;
        if ("stream" in read) this.data.set(read.stream, Buffer.concat([this.data.get(read.stream) ?? Buffer.alloc(0), read.bytes]));
        else this.got.push(ToHolder.parse(read.message));
      }
    })().catch(() => undefined);
    return this;
  }
  here(last: Record<string, number> = {}): void { this.channel.send({ type: "here", appVersion: "1.0", platform: "linux", abilities: ["commands"], folders: [], last }); }
  of<Type extends ToHolder["type"]>(type: Type): Extract<ToHolder, { type: Type }>[] { return this.got.filter((message): message is Extract<ToHolder, { type: Type }> => message.type === type); }
  async first<Type extends ToHolder["type"]>(type: Type): Promise<Extract<ToHolder, { type: Type }>> {
    await expect.poll(() => this.of(type).length, { message: type }).toBeGreaterThan(0);
    return this.of(type)[0] as Extract<ToHolder, { type: Type }>;
  }
}

let server: TestServer, ada: TestClient, bob: TestClient;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  expect((await bob.signIn("invitation", { code, username: "bob", password: bob.password })).state).toBe("signed-in");
  await bob.connect();
}, 60_000);
afterAll(() => server.stop());

const invite = async (client = ada) => {
  const { text, command, address } = await client.confirmed("devices.pair", { kind: "runner" });
  const join = readJoinText(text);
  if (!join) throw new Error("no join text");
  expect(command).toContain(`NH_JOIN=${text} `);
  expect(join.address).toBe(address);
  return join;
};
const joinWith = async (code: string, serverKey: string, identity = makeIdentity(), name = "desk") => {
  const fake = await new Fake().open(server.port, identity, serverKey, true);
  fake.channel.send({ type: "join", code, name, platform: "linux" });
  return Object.assign(fake, { identity });
};
const add = async (name: string, client = ada) => {
  const { code, key } = await invite(client);
  const fake = await joinWith(code, key, undefined, name);
  const { deviceId } = await fake.first("joined");
  fake.here();
  await fake.first("welcome");
  return { fake, deviceId, key, code, identity: fake.identity };
};
const mode = { mode: "auto-run" } as const;
const failure = (work: Promise<unknown>) => work.then(() => "went well", (error: unknown) => (error instanceof HolderError ? error.problem : String(error)));

it("joins with the right code once, and with nothing else", async () => {
  const { fake, deviceId, code, key, identity } = await add("desk");
  expect(await ada.call("devices.list", {})).toMatchObject([{ id: deviceId, name: "desk", online: true, mine: true, shared: false, appVersion: "1.0", abilities: ["commands"], keyWords: keyWords(identity.key) }]);
  // Used by another computer.
  expect((await (await joinWith(code, key)).first("refused")).why).toBe("code");
  // Older than an hour.
  const late = await invite();
  const clock = Date.now;
  try { Date.now = () => clock() + 61 * 60_000; expect((await (await joinWith(late.code, late.key)).first("refused")).why).toBe("code"); } finally { Date.now = clock; }
  // A key nobody added, and a server with another key.
  const stranger = await new Fake().open(server.port, makeIdentity(), key, false);
  stranger.here();
  expect((await stranger.first("refused")).why).toBe("removed");
  await expect(new Fake().open(server.port, identity, makeIdentity().key, false)).rejects.toThrow(/another key/);
  // The one that belongs here, but somebody else's proof: it says the key of the first and signs with its own.
  const thief = await new Fake().open(server.port, { ...makeIdentity(), key: identity.key }, key, false);
  try { thief.here(); } catch { /* it may be closed already */ }
  await expect.poll(() => thief.closed).toBe(true);
  expect(thief.got).toEqual([]);
  const newer = await new Fake().open(server.port, makeIdentity(), key, false, { version: 2 });
  await expect.poll(() => newer.closed).toBe(true);
  fake.ws.close();
  await ada.call("devices.remove", { id: deviceId });
}, 60_000);

it("refuses a browser's page and a member, and slows nobody else down", async () => {
  const page = new Fake();
  await expect(page.open(server.port, makeIdentity(), makeIdentity().key, false, { headers: { origin: `http://localhost:${server.port}` } })).rejects.toThrow();
  expect(page.status).toBe(403);
  await expect(bob.confirmed("devices.pair", { kind: "runner" })).rejects.toThrow(/Only administrators/);
  expect((await bob.call("server.info", {})).mayAddComputers).toBe(false);
});

it("gives a result once across a cut connection, or says that it is not known", async () => {
  const { fake, deviceId, key, identity } = await add("cut");
  const { id: owner } = (await ada.call("server.info", {})).user;
  const device = devicesOf(server.core.services).usable(owner, deviceId);
  if (!device) throw new Error("not there");
  const answer = device.call("w1", owner, { do: "exists", path: "/workspace/a" }, mode);
  let outcomes = 0;
  void answer.finally(() => { outcomes++; });
  const call = await fake.first("call");
  expect(call).toMatchObject({ n: 1, folderId: "w1", ownerId: owner });
  fake.ws.terminate();
  await wait(200);
  expect(device.online).toBe(true);
  const again = await new Fake().open(server.port, identity, key, false);
  again.here({ w1: 1 });
  expect((await again.first("call")).n).toBe(1);
  for (let i = 0; i < 2; i++) again.channel.send({ type: "result", folderId: "w1", n: 1, ok: true, value: true });
  expect(await answer).toBe(true);
  await expect.poll(() => again.of("ack").length).toBe(2);
  expect(outcomes).toBe(1);

  // Another person's folder keeps its owner, and an answer of a wrong shape is none.
  expect(await failure(device.call("w1", (await bob.call("server.info", {})).user.id, { do: "exists", path: "/workspace/a" }, mode))).toBe("unavailable");
  const odd = failure(device.call("w1", owner, { do: "exists", path: "/workspace/a" }, mode));
  await expect.poll(() => again.of("call").length).toBe(2);
  again.channel.send({ type: "result", folderId: "w1", n: 2, ok: true, value: "perhaps" });
  expect(await odd).toBe("failed");

  // Bytes both ways, larger than the window.
  const big = Buffer.alloc(700_000, 7);
  const out = device.openStream();
  const written = out.write(big).then(() => out.end());
  await expect.poll(() => again.data.get(out.number)?.length).toBe(256 * 1024);
  again.channel.send({ type: "credit", stream: out.number, bytes: 256 * 1024 });
  await expect.poll(() => again.data.get(out.number)?.length).toBe(512 * 1024);
  again.channel.send({ type: "credit", stream: out.number, bytes: 256 * 1024 });
  await written;
  expect(again.data.get(out.number)?.equals(big)).toBe(true);
  expect(again.of("end").some(({ stream }) => stream === out.number)).toBe(true);
  again.channel.sendData(1, big.subarray(0, 200_000));
  const read = (async () => { let length = 0; for await (const chunk of device.streamAt(1).read()) length += chunk.length; return length; })();
  await expect.poll(() => again.of("credit").some(({ stream }) => stream === 1)).toBe(true);
  again.channel.sendData(1, big.subarray(0, 100_000));
  again.channel.send({ type: "end", stream: 1 });
  expect(await read).toBe(300_000);

  // Cancelled: the caller has the answer at once, and the computer is told.
  const stop = new AbortController();
  const stopped = failure(device.call("w1", owner, { do: "exists", path: "/workspace/a" }, { ...mode, signal: stop.signal }));
  await expect.poll(() => again.of("call").length).toBe(3);
  stop.abort(new Error("stopped"));
  expect(await stopped).toContain("stopped");
  expect((await again.first("cancel")).n).toBe(3);

  const lost = failure(device.call("w1", owner, { do: "exists", path: "/workspace/a" }, mode));
  await expect.poll(() => again.of("call").length).toBe(4);
  const since = Date.now();
  again.ws.terminate();
  expect(await lost).toBe("interrupted");
  expect(Date.now() - since).toBeGreaterThan(28_000);
  expect(await failure(device.call("w1", owner, { do: "exists", path: "/workspace/a" }, mode))).toBe("unavailable");
  expect((await ada.call("devices.list", {}))[0]?.online).toBe(false);
  await ada.call("devices.remove", { id: deviceId });
}, 90_000);

it("keeps a computer from others until it is shared, and removes it with all sessions", async () => {
  const { fake, deviceId, key, identity } = await add("Zanzibar");
  const bobId = (await bob.call("server.info", {})).user.id;
  expect(await bob.call("devices.list", {})).toEqual([]);
  expect(devicesOf(server.core.services).usable(bobId, deviceId)).toBeUndefined();
  await expect(bob.confirmed("devices.update", { id: deviceId, shared: true })).rejects.toMatchObject({ code: "not-found" });
  await expect(bob.call("devices.remove", { id: deviceId })).rejects.toMatchObject({ code: "not-found" });
  await expect(ada.call("devices.update", { id: deviceId, shared: true })).rejects.toMatchObject({ code: "password-required" });
  await ada.confirmed("devices.update", { id: deviceId, shared: true });
  expect(await bob.call("devices.list", {})).toMatchObject([{ id: deviceId, mine: false, shared: true }]);
  await expect(bob.call("devices.update", { id: deviceId, name: "x" })).rejects.toMatchObject({ code: "not-found" });
  const theirs = failure(devicesOf(server.core.services).usable(bobId, deviceId)?.call("w9", bobId, { do: "exists", path: "/workspace/a" }, mode) ?? Promise.resolve());
  await fake.first("call");
  await ada.confirmed("devices.update", { id: deviceId, shared: false });
  expect(await theirs).toBe("unavailable");
  expect(await bob.call("devices.list", {})).toEqual([]);

  // The same computer of an older or newer kind.
  const newer = await new Fake().open(server.port, identity, key, false, { version: 0 });
  await expect.poll(() => newer.closed).toBe(true);
  expect((await ada.call("devices.list", {}))[0]?.problem).toMatch(/older version/);

  const waiting = await invite();
  const password = "another good password";
  await ada.confirmed("account.changePassword", { password });
  ada.password = password;
  expect(await ada.call("devices.list", {})).toEqual([]);
  expect((await fake.first("refused")).why).toBe("removed");
  expect((await (await joinWith(waiting.code, waiting.key)).first("refused")).why).toBe("code");
}, 60_000);

it("goes on counting after a restart, and notices what the command beside it removed", async () => {
  const before = await startTestServer();
  const eve = await before.administrator("eve");
  const { text } = await eve.confirmed("devices.pair", { kind: "runner" });
  const join = readJoinText(text), identity = makeIdentity();
  if (!join) throw new Error("no join text");
  const connect = async (to: TestServer, joining: boolean) => {
    const fake = await new Fake().open(to.port, identity, join.key, joining);
    if (joining) { fake.channel.send({ type: "join", code: join.code, name: "desk", platform: "linux" }); await fake.first("joined"); }
    fake.here(joining ? {} : { w2: 7 });
    await fake.first("welcome");
    return fake;
  };
  const owner = (await eve.call("server.info", {})).user.id;
  const ask = async (to: TestServer, fake: Fake, folder: string, count: number) => {
    const [{ id } = { id: "" }] = devicesOf(to.core.services).list(owner);
    const answer = devicesOf(to.core.services).usable(owner, id)?.call(folder, owner, { do: "exists", path: "/workspace/a" }, mode);
    await expect.poll(() => fake.of("call").length).toBe(count);
    const n = fake.of("call").at(-1)?.n ?? 0;
    fake.channel.send({ type: "result", folderId: folder, n, ok: true, value: false });
    expect(await answer).toBe(false);
    return n;
  };
  const first = await connect(before, true);
  expect(await ask(before, first, "w1", 1)).toBe(1);
  expect(await ask(before, first, "w1", 2)).toBe(2);
  await before.stop();
  const after = await startTestServer({ dir: before.dir });
  try {
    const second = await connect(after, false);
    expect(await ask(after, second, "w1", 1)).toBe(3);
    // The computer has seen more than the server remembers, as after a backup was put back.
    expect(await ask(after, second, "w2", 2)).toBe(8);
    expect(existsSync(after.dir)).toBe(true);
    after.core.services.db.run("DELETE FROM devices WHERE user_id = ?", owner);
    await expect.poll(() => second.of("refused")[0]?.why, { timeout: 20_000 }).toBe("removed");
    expect(typeof dropSecondFactor).toBe("function");
  } finally { await after.stop(); }
}, 90_000);
