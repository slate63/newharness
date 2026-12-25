// TEMPORARY: a runner of this test, with the real sandbox and doors of this machine, over the server's real port. Taken out again.
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { Doors } from "../../packages/core/src/workspace/door.ts";
import { sandboxSource } from "../../packages/core/src/workspace/engines/sandbox.ts";
import { Holder } from "../../packages/holder/src/holder.ts";
import { readJoinText } from "../../packages/protocol/src/holder.ts";
import { makeIdentity } from "../../packages/protocol/src/holder-channel.ts";
import type { TestClient } from "../fixtures/client.ts";
import type { TestServer } from "../fixtures/server.ts";

export type Runner = { deviceId: string; holder: Holder; copyWith: (file: string) => string };
export async function startRunner(server: TestServer, ada: TestClient): Promise<Runner> {
  const join1 = readJoinText((await ada.confirmed("devices.pair", { kind: "runner" })).text);
  if (!join1) throw new Error("no text");
  const wire = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/holder`, { headers: { host: `localhost:${server.port}` } });
    const came: (string | Uint8Array)[] = [];
    let [wake, isOver] = [() => {}, false];
    socket.on("message", (bytes: Buffer, isBinary) => { came.push(isBinary ? bytes : String(bytes)); wake(); });
    socket.on("close", () => { isOver = true; wake(); });
    await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    const next = async () => { for (;;) { const frame = came.shift(); if (frame !== undefined) return frame; if (isOver) throw new Error("closed"); await new Promise<void>((resolve) => { wake = resolve; }); } };
    return { send: (frame: string | Uint8Array) => socket.send(frame), next, close: () => socket.terminate() };
  };
  const place = mkdtempSync(join(tmpdir(), "nh-runner-"));
  const joined = Promise.withResolvers<string>();
  const holder = new Holder({
    wire, kind: "runner", identity: makeIdentity(), server: { key: join1.key, address: "the server" }, joining: { code: join1.code, name: "desk", joined: ({ deviceId }) => joined.resolve(deviceId) }, folders: () => [],
    engine: sandboxSource(() => ({ available: true })), doors: new Doors(join(place, "doors")), dataDir: join(place, "data"), abilities: ["commands"], platform: "test", appVersion: "1",
  });
  void holder.run();
  const deviceId = await joined.promise;
  await ada.confirmed("devices.update", { id: deviceId, shared: true });
  for (let tries = 0; !(await ada.call("devices.list", {}))[0]?.online; tries++) { if (tries > 100) throw new Error("the runner is not online"); await new Promise((done) => { setTimeout(done, 100); }); }
  const copies = join(place, "data", "copies");
  const copyWith = (file: string): string => {
    const found = readdirSync(copies, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith("/workspace")).map((path) => join(copies, path)).find((path) => existsSync(join(path, file)));
    if (!found) throw new Error(`no copy has ${file}`);
    return found;
  };
  return { deviceId, holder, copyWith };
}
