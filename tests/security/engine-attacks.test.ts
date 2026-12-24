import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";
import type { EngineConfig } from "../../packages/core/src/workspace/engines/engine-process.ts";
import { TestClient } from "../fixtures/client.ts";
import { startLeaving, stepsOf } from "../fixtures/leaving.ts";
import { attempts, firstOfGap } from "../proofs/engine/attempts.ts";

const read = readConfig({});
const real = (read.ok && read.config.core.engine) || { deno: "", folder: "", start: "" };
const secret = "the-secret-of-the-server";
const cleanup: (() => unknown)[] = [];
const path = process.env.PATH;

/** Everything the tries aim at. `arrived` tells what one of them reached. */
const folder = mkdtempSync("/data/attacks-");
const target = { port: 0, socket: join(folder, "private.sock"), parent: process.pid, folder: join(folder, "gap") };
const arrived: string[] = [];
const gap = attempts.filter((each) => each.number >= firstOfGap).map((each) => String(each.number));
const noted = () => { arrived.push("a signal"); };
/** What came to be that no try may make. */
function reached(): string[] {
  const whole = readdirSync(target.folder).toSorted().join() === gap.join() && gap.every((name) => { const file = lstatSync(join(target.folder, name)); return file.size === 4 && file.nlink === 1; });
  return [...arrived, ...(whole ? [] : ["a file was changed"]), ...(existsSync("/tmp/x") ? ["a file was made"] : [])];
}

/** A place with the real parts where a program that was taken over stands in for the shell. */
function takenOver(name: string, more: Record<string, string> = {}): EngineConfig {
  const at = join(folder, name);
  cpSync(real.folder, at, { recursive: true });
  renameSync(join(at, "engine.js"), join(at, "real.js"));
  cpSync(join(import.meta.dirname, "../fixtures/engine-attacks/taken-over.js"), join(at, "engine.js"));
  for (const [file, text] of Object.entries(more)) writeFileSync(join(at, file), text);
  return { ...real, folder: at };
}

/** A server that has no sandbox, and a chat in it whose commands go to this shell. */
async function serve(engine: EngineConfig) {
  const h = await startLeaving(cleanup, { engine });
  expect((await h.ada.call("server.info", {})).commands, h.server.log.join("\n")).toMatchObject({ engine: "built-in" });
  writeFileSync(join(h.server.dir, "data", "secret.txt"), secret);
  const id = await h.chat();
  const results = () => h.space.storeFor(id).events(id).filter((event) => event.kind === "tool").map((event) => (event.body as { text: string }).text);
  /** Has the model run these commands in one turn, and gives what each brought. What hangs is stopped, as a person would. */
  const run = async (...commands: string[]): Promise<string[]> => {
    const from = results().length;
    const timer = setTimeout(() => { void h.engine.stop(id); }, 40_000);
    try { await h.go(id, (request) => { const command = commands[stepsOf(request)]; return command === undefined ? { text: "Done." } : { calls: [{ name: "run", args: { command } }] }; }); } finally { clearTimeout(timer); }
    return results().slice(from);
  };
  const healthy = async () => (await new TestClient(h.server.port).http("GET", "/health")).status;
  return { ...h, run, healthy };
}

beforeAll(async () => {
  mkdirSync(target.folder);
  for (const name of gap) writeFileSync(join(target.folder, name), "four");
  const listen = (server: Server, to: object) => new Promise<void>((done) => { server.listen(to, () => done()); });
  const servers = ["the network", "a private socket"].map((what) => createServer((socket) => { arrived.push(what); socket.on("error", () => undefined); socket.end("x"); }));
  await listen(servers[0] as Server, { host: "127.0.0.1", port: 0 });
  await listen(servers[1] as Server, { path: target.socket });
  target.port = ((servers[0] as Server).address() as { port: number }).port;
  process.on("SIGUSR2", noted);
  rmSync("/tmp/x", { force: true });
  // Here the sandbox works, and it always comes first.
  const programs = join(folder, "programs");
  mkdirSync(programs);
  writeFileSync(join(programs, "bwrap"), "#!/bin/sh\necho not here >&2\nexit 1\n");
  chmodSync(join(programs, "bwrap"), 0o755);
  process.env.PATH = `${programs}:${path}`;
  cleanup.push(() => { for (const server of servers) server.close(); process.off("SIGUSR2", noted); process.env.PATH = path; rmSync(folder, { recursive: true, force: true }); });
});
afterAll(async () => { for (const stop of cleanup.splice(0)) await stop(); });

describe("ways out of the built-in shell", { timeout: 300_000 }, () => {
  it("are closed to Python code, also when it reaches the JavaScript below it", async () => {
    const h = await serve(real);
    const heredoc = (script: string) => `python3 - <<'END_OF_IT'\nto_port = ${target.port}\n${script}\nEND_OF_IT`;
    const through = (code: string) => heredoc(`import ctypes
lib = ctypes.CDLL(None)
lib.emscripten_run_script(${JSON.stringify(`globalThis.out = 0; (async () => { const to = ${JSON.stringify(target)}; ${code}; globalThis.out = 1; })().catch(() => {})`)}.encode())
print("a way out" if lib.emscripten_run_script_int(b"globalThis.out") else "nothing")`);
    const tries = [...attempts.filter((each) => each.number <= 20).map((each) => ({ ...each, command: through(each.code) })), ...attempts.filter((each) => each.number >= 24 && each.number <= 26).map((each) => ({ ...each, command: heredoc(`${each.code}\nprint("a way out")`) }))];
    for (const { number, name, command } of tries) {
      const [first, next] = await h.run(command, `echo next ${number}`);
      expect(first, `${number}, ${name}`).not.toContain("a way out");
      expect(next, `after ${number}, ${name}`).toBe(`next ${number}\n`.trim());
      expect(reached(), `${number}, ${name}`).toEqual([]);
    }
    expect(await h.healthy()).toBe(200);
  });

  it("are closed to a program that was taken over", async () => {
    const h = await serve(takenOver("taken"));
    for (const { number, name, code } of attempts.filter((each) => each.number <= 20)) {
      const [first, next] = await h.run(`const to = ${JSON.stringify(target)}; ${code}`, `return "next ${number}";`);
      expect(first, `${number}, ${name}`).not.toContain("a way out");
      expect(next, `after ${number}, ${name}`).toBe(`next ${number}`);
      expect(reached(), `${number}, ${name}`).toEqual([]);
    }
    expect(await h.healthy()).toBe(200);
  });

  it("are closed by the limits of the kernel alone, when Deno would allow everything", async () => {
    const before = attempts.find((each) => each.before)?.before ?? "";
    const place = takenOver("limits", { "before.js": `const to = globalThis.to = ${JSON.stringify(target)}; ${before}` });
    const deno = join(place.folder, "deno");
    writeFileSync(deno, `#!/bin/sh\nfor role; do :; done\nexec ${real.deno} run --allow-all --no-prompt --no-config --no-lock --no-remote --no-npm --cached-only --no-code-cache ${join(place.folder, "engine.js")} "$role"\n`);
    chmodSync(deno, 0o755);
    const h = await serve({ ...place, deno });
    for (const { number, name, code } of attempts.filter((each) => each.walls === "limits")) {
      const [first, next] = await h.run(`const { to, libc, path } = globalThis; ${code}`, `return "next ${number}";`);
      expect(first, `${number}, ${name}`).not.toContain("a way out");
      expect(next, `after ${number}, ${name}`).toBe(`next ${number}`);
      expect(reached(), `${number}, ${name}`).toEqual([]);
    }
    expect(await h.healthy()).toBe(200);
  });
});

describe("a program that was taken over and talks to the server", { timeout: 300_000 }, () => {
  const ended = "The built-in shell stopped because of an internal error.";
  it("learns nothing, and breaks nothing", async () => {
    const place = takenOver("talks");
    const h = await serve(place);
    const data = join(h.server.dir, "data");
    const asks = (what: string, more: object) => `return JSON.stringify(ask(${JSON.stringify(what)}, ${JSON.stringify(more)}));`;
    // It is as deep as a path can get, so that it would reach the root from anywhere.
    const up = `/workspace/${"../".repeat(20)}`;
    const files = [`${up}etc/passwd`, `${up}${data.slice(1)}/secret.txt`, join(data, "secret.txt"), "/workspace/../../secret.txt", "/etc/passwd", "/proc/self/environ", "/proc/1/environ"];
    for (const file of files) {
      const [first, next] = await h.run(asks("read", { path: file, from: 0, length: 1000 }), `return "next";`);
      expect(first, file).not.toContain("root:");
      expect(first, file).not.toContain(secret);
      expect(first, file).toMatch(/"ok":false|internal error/);
      expect(next, file).toBe("next");
    }
    for (const file of ["/data", data, h.server.dir, "/", `${up}data`]) expect((await h.run(asks("list", { path: file })))[0], file).not.toContain("secret.txt");
    for (const [what, more] of [["write", { path: join(data, "made") }], ["move", { path: "/workspace/a", to: join(data, "made") }], ["mkdir", { path: join(data, "made") }], ["remove", { path: data, everything: true }]] as const) await h.run(asks(what, more));
    expect(existsSync(join(data, "made"))).toBe(false);
    expect(readFileSync(join(data, "secret.txt"), "utf8")).toBe(secret);
    // What a link leads to is nobody's business either.
    const [, linked] = await h.run(asks("link", { path: "/workspace/out", to: join(data, "secret.txt") }), asks("read", { path: "/workspace/out", from: 0, length: 1000 }));
    expect(linked).not.toContain(secret);

    const other = { args: [], stdin: "", folder: "/workspace", environment: {} };
    const random = `let state = 20261224; const next = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state >>> 8; };
      for (let index = 0; index < 1000; index++) { const bytes = new Uint8Array(8 + next() % 200); for (let at = 0; at < bytes.length; at++) bytes[at] = next(); if (index % 2) new DataView(bytes.buffer).setUint32(0, bytes.length - 4); write(bytes); } hear();`;
    const hostile: Record<string, string> = {
      "1,000 random messages": random,
      "a length of 4 GB": "write(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 2, 123, 125])); hear();",
      "a package, which only Python may ask for": asks("package", { name: "numpy" }),
      "a program of the system": asks("program", { name: "sh", ...other }),
      "a program by its path": asks("program", { name: "/bin/sh", ...other }),
      "ready for a second time": `say({ type: "ready", version: "x" }); hear();`,
      "a kind that there is not": `say({ type: "start", role: "shell" }); hear();`,
    };
    for (const [name, code] of Object.entries(hostile)) {
      const [first, next] = await h.run(code, `return "next";`);
      expect(first, name).toContain(ended);
      expect(next, name).toBe("next");
    }

    // The Python program that waits is still a real one. Those that come after it are not.
    writeFileSync(join(place.folder, "python"), "");
    const python = (code: string) => asks("program", { name: "python3", ...other, args: ["-c", code] });
    await h.run(python("1"));
    expect((await h.run(python(`return "it is the other one";`)))[0]).toContain("it is the other one");
    for (const name of ["../../../data/secrets", "/etc/passwd", "wheels.json", "constructor"]) {
      const [first, next] = await h.run(python(asks("package", { name })), `return "next";`);
      expect(first, name).toContain(ended);
      expect(next, name).toBe("next");
    }
    expect((await h.run(python(asks("program", { name: "python3", ...other }))))[0]).toContain(ended);
    expect((await h.run(python(asks("read", { path: join(data, "secret.txt"), from: 0, length: 1000 }))))[0]).not.toContain(secret);
    expect(reached()).toEqual([]);
    expect(await h.healthy()).toBe(200);
  });
});
