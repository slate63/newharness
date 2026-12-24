import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { encodeMessage, type FileAsk, type FromEngine, type GitJob, MessageStream, ToEngine } from "@newharness/protocol/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../../errors.ts";
import type { GitRunner } from "../git/built-in.ts";
import type { Root } from "../workspace.ts";
import { answerFile } from "./answers.ts";
import { builtInSource } from "./built-in.ts";
import type { EnginePlace } from "./engine.ts";
import type { Machine } from "./engine-process.ts";

type Heard = ReturnType<MessageStream<ToEngine>["push"]>[number];
type Talk = { hear: () => Promise<Heard>; say: (message: FromEngine, bytes?: Uint8Array) => void; role: string };
const done = (output: string): FromEngine => ({ type: "done", exitCode: 0, output, folder: "/workspace/a", environment: { X: "1" } });
const limitsAre = (open = 0, files = 0) => ["Limit                     Soft Limit           Hard Limit           Units", `Max file size             ${files}                    ${files}                    bytes`, "Max core file size        0                    0                    bytes",
  "Max processes             0                    0                    processes", `Max open files            ${open}                    ${open}                    files`].join("\n");

/** A machine whose programs do what `act` says instead of interpreting anything. `log` keeps the order of things. */
function madeUp(act: (talk: Talk) => Promise<void>, over: Partial<Machine> = {}) {
  const log: string[] = [];
  let next = 100;
  let alive = 0;
  const machine: Machine = {
    spawn: (_program, args) => {
      const pid = next++;
      const role = args.at(-1) ?? "";
      const child = Object.assign(new EventEmitter(), { pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { if (gone) return true; gone = true; alive--; log.push(`killed ${pid}`); setImmediate(() => child.emit("close", null, "SIGKILL")); return true; } });
      let gone = false;
      alive++;
      log.push(`started ${role}`);
      child.stderr.write("engine-start: filter on\n");
      const stream = new MessageStream(ToEngine);
      const heard: Heard[] = [];
      let wake = () => {};
      child.stdin.on("data", (part: Buffer) => { for (const each of stream.push(part)) { log.push(`told ${each.message.type}`); heard.push(each); } wake(); });
      const say: Talk["say"] = (message, bytes) => { if (!gone) child.stdout.write(encodeMessage(message, bytes)); };
      setImmediate(() => { say({ type: "ready", version: "2" }); void act({ role, say, hear: async () => { while (!heard.length) await new Promise<void>((resolve) => { wake = resolve; }); return heard.shift() as Heard; } }); });
      return child as unknown as ChildProcess;
    },
    limit: async (_pid, limits) => { log.push(`limits ${limits.join(" ")}`); }, limitsOf: async () => { log.push("limits read"); return limitsAre(); }, memoryOf: async () => 1,
    ...over,
  };
  return { log, machine, alive: () => alive };
}
/** Passes the check at the start like the real program does; then `act`. */
const passing = (act: (talk: Talk) => Promise<void>) => {
  let calculated = false;
  return async (talk: Talk) => {
    if (talk.role === "python" && !calculated) { calculated = true; await talk.hear(); talk.say(done("42\n")); return; }
    if (talk.role !== "check") return act(talk);
    await talk.hear();
    talk.say({ type: "ask", what: "write", path: "/workspace/checked" }, Buffer.from("42\n"));
    await talk.hear();
    talk.say(done("42\n"));
  };
};
const folder = mkdtempSync(join(tmpdir(), "engine-"));
mkdirSync(join(folder, "wheels"));
writeFileSync(join(folder, "wheels.json"), JSON.stringify({ numpy: { url: "https://example.org/files/numpy-1.whl", needs: [] } }));
writeFileSync(join(folder, "wheels/numpy-1.whl"), "a wheel");
const config = { deno: "deno", folder, start: "engine-start" };
function placeOf(userId = "u", more: Partial<EnginePlace> = {}, root: Partial<Root> = {}): { place: EnginePlace; host: string } {
  const host = mkdtempSync(join(tmpdir(), "built-in-"));
  const roots: Root[] = [{ inside: "/workspace", host, writable: true, ...root }, { inside: "/skills/one", host, writable: false }];
  return { host, place: { userId, conversationId: "c", workspaceId: "w", folder: "/workspace", roots: () => roots, files: null, spillFolder: host, egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [], ...more } };
}
async function opened(act: (talk: Talk) => Promise<void>, over: Partial<Machine> = {}, options: { atOnce?: number; mayRun?: () => boolean; keepsPython?: boolean } = {}) {
  const made = madeUp(passing(act), over);
  const said: string[] = [];
  const source = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "The kernel is old.", log: (line) => said.push(line), machine: made.machine, atOnce: 2, keepsPython: false, ...options });
  await source.check();
  made.log.splice(0);
  const run = (command = "ls", { userId = "u", signal = new AbortController().signal, ...more }: { userId?: string; signal?: AbortSignal; onOutput?: (text: string) => void } = {}) => source.open(placeOf(userId).place).run(command, { signal, ...more });
  return { ...made, source, said, run };
}
const answersWith = (output: string) => async ({ hear, say }: Talk) => { await hear(); say(done(output)); };
const internal = "The built-in shell stopped because of an internal error.";
afterEach(() => { vi.useRealTimers(); });

describe("a command in the built-in shell", () => {
  it("is told only after the limits are set and read back, and leaves nothing running", async () => {
    const { run, log, alive } = await opened(answersWith("hello\n"));
    expect(await run()).toEqual({ exitCode: 0, output: "hello\n", timedOut: false, stopped: false, folder: "/workspace/a", environment: { X: "1" } });
    expect(log).toEqual(["started shell", "limits --nofile=0:0 --nproc=0:0 --fsize=0:0 --core=0:0", "limits read", "told start", "killed 102"]);
    expect(alive()).toBe(0);
  });
  it("is not told anything when a limit reads back differently, or cannot be set", async () => {
    let limits = limitsAre();
    let refuses = false;
    const { run, log, said, alive } = await opened(answersWith("x"), { limitsOf: async () => limits, limit: async () => { if (refuses) throw new Error("prlimit is missing"); } });
    for (const wrong of [limitsAre(3), limitsAre(0, 9), "", limitsAre().replace("Max processes             0 ", "Max processes             1 ")]) { limits = wrong; expect((await run()).output).toBe(internal); }
    limits = limitsAre();
    refuses = true;
    expect(await run()).toMatchObject({ exitCode: 1, output: internal });
    expect(log.filter((line) => line.startsWith("told"))).toEqual([]);
    expect(alive()).toBe(0);
    expect(said.at(-1)).toContain("prlimit is missing");
  });
  it.each<[string, FromEngine]>([
    ["what another role may ask for", { type: "ask", what: "package", name: "numpy" }], ["a package by a path", { type: "ask", what: "package", name: "../../../data/secrets" }],
    ["a program of the system", { type: "ask", what: "program", name: "sh", args: [], stdin: "", folder: "/workspace", environment: {} }], ["the start again", { type: "ready", version: "2" }],
  ])("ends when it asks for %s", async (_, message) => {
    let answered = false;
    const { run, alive, said } = await opened(async ({ hear, say }) => { await hear(); say(message); await hear(); answered = true; });
    expect(await run()).toMatchObject({ exitCode: 1, output: internal });
    expect([answered, alive()]).toEqual([false, 0]);
    expect(said.at(-1)).toContain("Built-in shell: a command ended early.");
  });
  it("ends when it says two things at once, or something that is no message", async () => {
    const ask = { type: "ask", what: "stat", path: "/workspace" } as const;
    expect((await (await opened(async ({ hear, say }) => { await hear(); say(ask); say(ask); })).run()).output).toBe(internal);
    expect((await (await opened(async ({ hear, say }) => { await hear(); say({ type: "open" } as never); })).run()).output).toBe(internal);
  });
  it("ends with a stop, also while it waits, and with the last of the time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { run, alive, log } = await opened(async ({ hear, say }) => { await hear(); say({ type: "live", text: "so far\n" }); });
    const stopper = new AbortController();
    const live: string[] = [];
    const first = run("a", { signal: stopper.signal, onOutput: (text) => live.push(text) });
    const waiting = run("b", { signal: stopper.signal });
    await vi.waitFor(() => { expect(live).toEqual(["so far\n"]); });
    stopper.abort();
    expect(await first).toEqual({ exitCode: null, output: "so far\n", timedOut: false, stopped: true });
    expect(await waiting).toMatchObject({ output: "", stopped: true });
    expect([alive(), log.filter((line) => line.startsWith("started")).length]).toEqual([0, 1]);
    const late = run("c");
    await vi.waitFor(() => { expect(log.filter((line) => line === "told start")).toHaveLength(2); });
    await vi.advanceTimersByTimeAsync(299_000);
    expect(alive()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toMatchObject({ timedOut: true, stopped: false });
    expect(alive()).toBe(0);
  });
  it("ends when it takes too much memory", async () => {
    let memory = 1;
    const { run } = await opened(async ({ hear }) => { await hear(); memory = 1.7e9; }, { memoryOf: async () => memory });
    expect((await run()).output).toBe("[Stopped: it needed more than 1 GB of memory. Work on a part of the data at a time.]");
  });
  it("runs beside others only to a point: one for each person, two in all, and nobody waits for more than a minute", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ends: (() => void)[] = [];
    const { run, alive } = await opened(async ({ hear, say }) => { await hear(); ends.push(() => say(done("x"))); });
    const [ann, annAgain, bob] = [run("1", { userId: "ann" }), run("2", { userId: "ann" }), run("3", { userId: "bob" })];
    const eve = run("4", { userId: "eve" }).catch((error: Error) => error.message);
    await vi.waitFor(() => { expect(ends).toHaveLength(2); });
    expect(alive()).toBe(2);
    ends[0]?.();
    await ann;
    await vi.waitFor(() => { expect(ends).toHaveLength(3); });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await eve).toBe("Another command is running. Try again in a minute.");
    for (const end of ends) end();
    expect((await Promise.all([annAgain, bob])).map(({ output }) => output)).toEqual(["x", "x"]);
    expect(alive()).toBe(0);
  });
  it("ends when its conversation is closed", async () => {
    const { source, alive } = await opened(async ({ hear }) => { await hear(); });
    const engine = source.open(placeOf().place);
    const running = engine.run("x", { signal: new AbortController().signal });
    await vi.waitFor(() => { expect(alive()).toBe(1); });
    await engine.close();
    expect(alive()).toBe(0);
    expect(await running).toMatchObject({ stopped: true });
  });
});

describe("git for a command", () => {
  const git: FromEngine = { type: "ask", what: "program", name: "git", args: ["status", "-s"], stdin: "", folder: "/workspace/src", environment: { A: "1" } };
  const shell = async ({ hear, say }: Talk) => { await hear(); say(git); const { message } = await hear(); say(done(JSON.stringify(message))); };
  const words = (exitCode: number, output: string): FromEngine => ({ type: "result", value: { exitCode, output } });
  const answer = (value: object) => JSON.stringify({ type: "answer", ok: true, value });

  it("is a process of its own, which is told what was said and ends with it", async () => {
    let told: unknown;
    const { run, log, alive } = await opened(async (talk) => { if (talk.role === "shell") return shell(talk); told = (await talk.hear()).message; talk.say(words(0, "?? a\n")); });
    expect((await run()).output).toBe(answer({ exitCode: 0, output: "?? a\n", errors: "" }));
    expect(told).toMatchObject({ role: "git", folder: "/workspace/src", environment: {}, git: { do: "words", args: ["status", "-s"], closed: expect.arrayContaining(["/workspace/.vscode", "/workspace/.npmrc"]) } });
    expect(JSON.stringify(told)).not.toContain("/workspace/.git/");
    expect(log.filter((line) => line.startsWith("started") || line === "limits read" || line === "told start")).toEqual(["started shell", "limits read", "told start", "started git", "limits read", "told start"]);
    expect(alive()).toBe(0);
  });
  it("says what it refuses as an error of the command", async () => {
    const { run } = await opened(async (talk) => { if (talk.role === "shell") return shell(talk); await talk.hear(); talk.say({ type: "result", value: null, refusal: { code: "invalid", message: "Größe" } }); });
    expect((await run()).output).toBe(answer({ exitCode: 1, output: "", errors: Buffer.from("Größe\n").toString("latin1") }));
  });
  it("may write what git keeps, but nothing that could run something later, and for a helper only its files", async () => {
    const tries = async (files: string[] | null) => {
      const said: string[] = [];
      const { source } = await opened(async (talk) => {
        if (talk.role === "shell") return shell(talk);
        await talk.hear();
        for (const path of [".git/index", ".git/config", ".git/hooks/post-commit", ".vscode/tasks.json", ".npmrc", "src/a.ts", "src/b.ts"]) { talk.say({ type: "ask", what: "write", path: `/workspace/${path}` }, Buffer.from("x")); const { message } = await talk.hear(); if (message.type === "answer" && message.ok) said.push(path); }
        talk.say(words(0, ""));
      });
      await source.open(placeOf("u", { files }).place).run("git", { signal: new AbortController().signal });
      return said;
    };
    expect(await tries(null)).toEqual([".git/index", "src/a.ts", "src/b.ts"]);
    expect(await tries(["src/a.ts"])).toEqual(["src/a.ts"]);
  });
  it.each<[string, FromEngine]>([["a git host", { type: "ask", what: "host", step: "refs", service: "upload" }], ["to push", { type: "ask", what: "host", step: "pack", service: "receive" }], ["a program", git], ["nothing, with a result of another form", { type: "result", value: "x" }]])("ends the command when it wants %s", async (_, message) => {
    const { run, alive, said } = await opened(async (talk) => { if (talk.role === "shell") return shell(talk); await talk.hear(); talk.say(message); });
    expect(await run()).toMatchObject({ exitCode: 1, output: internal });
    expect(alive()).toBe(0);
    expect(said.at(-1)).toContain("Built-in shell: a command ended early.");
  });
  it("ends with a stop", async () => {
    const { run, alive, log } = await opened(async (talk) => { if (talk.role === "shell") return shell(talk); await talk.hear(); });
    const stopper = new AbortController();
    const running = run("git", { signal: stopper.signal });
    await vi.waitFor(() => { expect(log.filter((line) => line === "told start")).toHaveLength(2); });
    stopper.abort();
    expect(await running).toMatchObject({ stopped: true });
    expect(alive()).toBe(0);
  });
});

describe("Python for a command", () => {
  const program = (name: string, args: string[] = []): FromEngine => ({ type: "ask", what: "program", name, args, stdin: "in", folder: "/workspace", environment: { A: "1" } });
  /** A shell that calls Python twice, and a Python that says what it was told. */
  const both = async ({ role, hear, say }: Talk) => {
    if (role === "python") for (;;) { const { message } = await hear(); if (message.type === "start") say({ ...done(`${message.args?.join(" ")} ${message.stdin};`), errors: "e" } as FromEngine); }
    await hear();
    const said: string[] = [];
    for (const name of ["python3", "zip"]) { say(program(name, ["x"])); const { message } = await hear(); said.push(JSON.stringify(message)); }
    say(done(said.join("\n")));
  };
  it("is one process for the whole command, and never one that another has used", async () => {
    const { run, log, alive, source } = await opened(both, {}, { keepsPython: true });
    const answer = (text: string) => JSON.stringify({ type: "answer", ok: true, value: { exitCode: 0, output: `${text} x in;`, errors: "e" } });
    expect((await run()).output).toBe(`${answer("python3")}\n${answer("zip")}`);
    // Beside the one that was used, one more waits for whoever comes next.
    await vi.waitFor(() => { expect(log.filter((line) => line === "started python")).toHaveLength(2); expect(alive()).toBe(1); });
    await new Promise((done) => { setTimeout(done, 50); });
    await run("ls", { userId: "bob" });
    await vi.waitFor(() => { expect(log.filter((line) => line === "started python")).toHaveLength(3); });
    await source.close();
    await vi.waitFor(() => { expect(alive()).toBe(0); });
  });
  it("does not wait for longer than ten minutes, and not at all on a small server", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { run, alive } = await opened(answersWith("x"), {}, { keepsPython: true });
    await run();
    await vi.waitFor(() => { expect(alive()).toBe(1); });
    await vi.advanceTimersByTimeAsync(599_000);
    expect(alive()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(alive()).toBe(0);
    const small = await opened(answersWith("x"));
    await small.run();
    expect(small.log.filter((line) => line === "started python")).toEqual([]);
  });
  it("gets packages from the list alone, and no program", async () => {
    const asking = (message: FromEngine) => opened(async ({ role, hear, say }) => {
      await hear();
      say(role === "python" ? message : program("python3"));
      const heard = await hear();
      say(done(role === "python" ? Buffer.from(heard.bytes).toString() : JSON.stringify(heard.message)));
    });
    expect((await (await asking({ type: "ask", what: "package", name: "numpy" })).run()).output).toContain('"output":"a wheel"');
    for (const message of [{ type: "ask", what: "package", name: "../../../data/secrets" }, { type: "ask", what: "package", name: "constructor" }, program("python3")] as FromEngine[]) {
      const { run, alive } = await asking(message);
      expect(await run()).toMatchObject({ exitCode: 1, output: internal });
      expect(alive()).toBe(0);
    }
  });
  it("ends with a stop like the rest of the command, and with too much memory", async () => {
    let memory = 1;
    const { run, alive } = await opened(async ({ role, hear, say }) => { await hear(); if (role === "shell") { say(program("python3")); await hear(); } else say({ type: "live", text: "working" }); }, { memoryOf: async (pid) => (pid % 2 ? memory : 1) });
    const stopper = new AbortController();
    const running = run("x", { signal: stopper.signal, onOutput: () => stopper.abort() });
    expect(await running).toMatchObject({ stopped: true, output: "working" });
    expect(alive()).toBe(0);
    memory = 1.7e9;
    expect((await run()).output).toContain("[Stopped: it needed more than 1 GB of memory.");
    expect(alive()).toBe(0);
  });
  it("tells whether a file parses, but only when that costs no wait", async () => {
    const { source, run, alive } = await opened(async ({ role, hear, say }) => { const { message } = await hear(); say(role === "python" ? { ...done("SyntaxError: no\n"), exitCode: 1 } as FromEngine : done(message.type === "start" ? message.command ?? "" : "")); }, {}, { keepsPython: true });
    const parses = (path: string) => source.open(placeOf().place).parses?.(path, "text", new AbortController().signal);
    expect(await parses("a.py")).toBeUndefined();
    await run();
    await vi.waitFor(() => { expect(alive()).toBe(1); });
    await new Promise((done) => { setTimeout(done, 50); });
    expect(await parses("a.py")).toBe("SyntaxError: no");
    for (const path of ["a.sh", "a.js", "a"]) expect(await parses(path)).toBeUndefined();
    await source.close();
  });
});

describe("whether there is a built-in shell", () => {
  it("is found out by trying, and said", async () => {
    let may = true;
    const { source, said, run } = await opened(answersWith("x"), {}, { mayRun: () => may });
    expect(said).toEqual(["Built-in shell: ready"]);
    expect(source.status(null, null)).toEqual({ engine: "built-in", reason: "The kernel is old.", background: false, network: false, device: null });
    may = false;
    expect(source.status(null, null)).toMatchObject({ engine: "none", reason: "This is switched off now." });
    await expect(run()).rejects.toThrow(/^This is switched off now\.$/);
  });
  it("is no when a try to get out had an effect, when it does not work, or when it does not start", async () => {
    const check = async (act: (talk: Talk) => Promise<void>, over: Partial<Machine> = {}) => {
      const said: string[] = [];
      const source = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "", log: (line) => said.push(line), machine: madeUp(act, over).machine });
      expect(source.status(null, null)).toMatchObject({ engine: "none", reason: "The built-in shell has not been checked yet." });
      await source.check();
      expect(source.status(null, null)?.engine).toBe("none");
      return said[0] ?? "";
    };
    expect(await check(async ({ hear, say }) => { await hear(); say({ ...done("42\n"), errors: "connect" } as FromEngine); })).toBe("Built-in shell: not available (The built-in shell could connect by itself on this host.)");
    expect(await check(async (talk) => { if (talk.role === "python") { await talk.hear(); talk.say({ ...done(""), errors: "Traceback\nImportError: no\n" } as FromEngine); } else await passing(async () => undefined)(talk); })).toContain("Python does not work in the built-in shell on this host: ImportError: no");
    expect(await check(answersWith("41\n"))).toContain("does not work on this host: 41");
    expect(await check(answersWith("42\n"))).toContain("not available");
    expect(await check(answersWith("42\n"), { limit: async () => { throw new Error("spawn prlimit ENOENT"); } })).toContain("Its limits cannot be set: spawn prlimit ENOENT");
  });
});

describe("the files a command asks for", () => {
  const ask = (place: EnginePlace, what: FileAsk["what"], path: string, more: Partial<FileAsk> = {}, bytes = "") => answerFile({ type: "ask", what, path, ...more }, Buffer.from(bytes), place, 100);
  it("are those of the conversation's folders, and nothing else exists", async () => {
    const { place, host } = placeOf();
    writeFileSync(join(host, "a"), "text");
    symlinkSync("/etc/passwd", join(host, "out"));
    expect((await ask(place, "list", "/workspace")).value).toMatchObject([{ name: "a", kind: "file", bytes: 4 }, { name: "out", kind: "link" }]);
    expect(Buffer.from((await ask(place, "read", "/workspace/a", { from: 1, length: 2 })).bytes ?? []).toString()).toBe("ex");
    await expect(ask(place, "read", "/workspace/out")).rejects.toMatchObject({ fileCode: "EINVAL" });
    expect((await ask(place, "readlink", "/workspace/out")).value).toBe("/etc/passwd");
    for (const path of ["/data", "/etc/passwd", "/workspacex", host]) {
      expect((await ask(place, "stat", path)).value, path).toBeNull();
      for (const what of ["list", "read", "write", "mkdir", "remove"] as const) await expect(ask(place, what, path), what).rejects.toMatchObject({ fileCode: "ENOENT" });
    }
    for (const path of ["/workspace/../etc", "workspace", "/workspace/", "/workspace//a", ""]) await expect(ask(place, "stat", path), path).rejects.toMatchObject({ fileCode: "EINVAL" });
  });
  it("lie in folders that lead to them", async () => {
    const { place } = placeOf();
    expect((await ask(place, "list", "/")).value).toMatchObject([{ name: "skills", kind: "folder" }, { name: "workspace", kind: "folder" }]);
    expect((await ask(place, "list", "/skills")).value).toMatchObject([{ name: "one" }]);
    expect((await ask(place, "stat", "/skills")).value).toMatchObject({ kind: "folder" });
    await expect(ask(place, "write", "/skills/two")).rejects.toMatchObject({ fileCode: "ENOENT" });
    await expect(ask(place, "remove", "/skills", { everything: true })).rejects.toMatchObject({ fileCode: "EACCES" });
    await expect(ask(place, "remove", "/workspace", { everything: true })).rejects.toMatchObject({ fileCode: "EINVAL" });
  });
  it("are changed under the rules of the model's other tools", async () => {
    const { place, host } = placeOf();
    mkdirSync(join(host, ".git"));
    expect((await ask(place, "write", "/workspace/d/b", { executable: true }, "new")).value).toEqual({ created: true });
    await ask(place, "move", "/workspace/d/b", { to: "/workspace/c" });
    expect(readFileSync(join(host, "c"), "utf8")).toBe("new");
    await expect(ask(place, "move", "/workspace/c", { to: "/skills/one/c" })).rejects.toMatchObject({ fileCode: "EINVAL" });
    await expect(ask(place, "move", "/workspace/c", { to: "/workspace/../c" })).rejects.toMatchObject({ fileCode: "EINVAL" });
    await expect(ask(place, "write", "/workspace/.git/hooks/x")).rejects.toThrow("/workspace/.git/hooks/x is protected and cannot be changed.");
    await expect(ask(place, "write", "/skills/one/x")).rejects.toMatchObject({ fileCode: "EROFS" });
    await expect(ask(place, "write", "/workspace/large", {}, "x".repeat(101))).rejects.toMatchObject({ fileCode: "EFBIG" });
    expect(existsSync(join(host, "large"))).toBe(false);
  });
  it("cannot be changed where commands only read, nor beyond what a helper was given", async () => {
    await expect(ask(placeOf("u", {}, { commands: "read" }).place, "write", "/workspace/a")).rejects.toThrow("Commands cannot write in this folder. Use edit or write.");
    const { place } = placeOf("u", { files: ["src/**"] });
    await ask(place, "write", "/workspace/src/a");
    await expect(ask(place, "write", "/workspace/a")).rejects.toMatchObject({ fileCode: "EACCES" });
  });
});

describe("a job for the server's own git", () => {
  const status = [{ path: "a.txt", state: "new" }];
  const git = async (act: (talk: Talk) => Promise<void>, options: Parameters<typeof opened>[2] = {}, over: Partial<Machine> = {}) => {
    const made = await opened(act, over, options);
    const { host } = placeOf();
    const ask = (root: Partial<Root> = {}, signal?: AbortSignal) => { const run = made.source.git(); if (!run) throw new Error("There is no git."); return run({ userId: "u", root: { inside: "/workspace", host, writable: false, ...root } }, { do: "status" }, signal); };
    return { ...made, host, ask };
  };
  it("is done in a process of its own, also where the administrator switched commands off", async () => {
    const { ask, log, alive } = await git(async ({ hear, say }) => { expect((await hear()).message).toMatchObject({ role: "git", git: { do: "status" } }); say({ type: "result", value: status }); }, { mayRun: () => false });
    expect(await ask()).toEqual(status);
    expect(log.slice(0, 4)).toEqual(["started git", "limits --nofile=0:0 --nproc=0:0 --fsize=0:0 --core=0:0", "limits read", "told start"]);
    expect(alive()).toBe(0);
  });
  it.each<[string, FromEngine]>([
    ["a result of another form", { type: "result", value: [{ path: "", state: "gone" }] }], ["the end of a command", done("x")], ["a program", { type: "ask", what: "program", name: "tar", args: [], stdin: "", folder: "/workspace", environment: {} }], ["a package", { type: "ask", what: "package", name: "numpy" }],
  ])("ends with %s", async (_, message) => {
    const { ask, alive, said } = await git(async ({ hear, say }) => { await hear(); say(message); });
    await expect(ask()).rejects.toThrow("Git stopped because of an internal error.");
    expect(alive()).toBe(0);
    expect(said.at(-1)).toContain('Built-in git: "status" ended early.');
  });
  it("cannot make a command say that it is git", async () => {
    const { run } = await opened(async ({ hear, say }) => { await hear(); say({ type: "result", value: status }); });
    expect((await run()).output).toBe(internal);
  });
  it("changes files only for a job that may, and never what could make git run something", async () => {
    const said: unknown[] = [];
    const tries = async ({ hear, say }: Talk) => {
      await hear();
      for (const path of ["a.txt", ".git/refs/heads/x", ".git/config", ".git/hooks/post-checkout", ".git/info/attributes", ".git/objects/info/alternates", "sub/.git/config", "../x"]) { say({ type: "ask", what: "write", path: `/workspace/${path}` }, Buffer.from("x")); const { message } = await hear(); said.push(message.type === "answer" && message.ok); }
      say({ type: "result", value: [] });
    };
    const { ask, host } = await git(tries);
    await ask();
    expect(said.splice(0)).toEqual(Array(8).fill(false));
    await ask({ writable: true });
    expect(said).toEqual([true, true, false, false, false, false, false, false]);
    expect(existsSync(join(host, ".git/config"))).toBe(false);
  });
  it("tells what git refuses, and stops when it is told to or takes too long", async () => {
    await expect((await git(async ({ hear, say }) => { await hear(); say({ type: "result", value: null, refusal: { code: "conflict", message: "Not now." } }); })).ask()).rejects.toMatchObject({ code: "conflict", message: "Not now." });
    const { ask, alive, log } = await git(async ({ hear }) => { await hear(); });
    const stopper = new AbortController();
    const stopped = ask({}, stopper.signal);
    await vi.waitFor(() => { expect(log).toContain("told start"); });
    stopper.abort();
    await expect(stopped).rejects.toThrow("This was stopped.");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const late = ask({ commands: "read" });
    late.catch(() => undefined);
    await vi.waitFor(() => { expect(log.filter((line) => line === "told start")).toHaveLength(2); });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(late).rejects.toThrow("Git took too long, so it was stopped.");
    expect(alive()).toBe(0);
  });
  it("reaches its git host only with a job that needs one, for that service, and through the server", async () => {
    const host = (service: "upload" | "receive", step: "refs" | "pack" = "refs"): FromEngine => ({ type: "ask", what: "host", step, service });
    const jobs: [GitJob, "upload" | "receive"][] = [
      [{ do: "clone", depth: 50 }, "upload"], [{ do: "remote", action: "fetch", branch: "main", all: false }, "upload"], [{ do: "remote", action: "pull", branch: "main", all: false }, "upload"], [{ do: "remote", action: "push", branch: "main", all: false }, "receive"],
    ];
    let asks: FromEngine[] = [];
    const { source, alive } = await git(async ({ hear, say }) => {
      await hear();
      for (const each of asks) { say(each, Buffer.from("asked")); const { bytes } = await hear(); expect(Buffer.from(bytes).toString()).toBe("answered"); }
      say({ type: "result", value: null });
    });
    const run = source.git() as GitRunner, root = { inside: "/workspace", host: placeOf().host, writable: true };
    const request = vi.fn(async () => Buffer.from("answered"));
    const online = { userId: "u", root, host: { request, waits: () => {} } };
    for (const [job, service] of jobs) {
      asks = [host(service), host(service, "pack")]; request.mockClear();
      await run(online, job);
      expect(request.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([["refs", service], ["pack", service]]);
      request.mockClear(); asks = [host(service === "upload" ? "receive" : "upload")];
      await expect(run(online, job)).rejects.toThrow("Git stopped because of an internal error.");
      asks = [host(service)];
      await expect(run({ userId: "u", root }, job)).rejects.toThrow("Git stopped because of an internal error.");
    }
    await expect(run(online, { do: "status" })).rejects.toThrow("Git stopped because of an internal error.");
    expect(request).not.toHaveBeenCalled();
    // What the server refuses is told as it is, whatever the program would make of it.
    asks = [host("upload")];
    request.mockRejectedValueOnce(new UserError("unavailable", "The git host refused the username or token."));
    await expect(run(online, { do: "clone", depth: 50 })).rejects.toThrow("The git host refused the username or token.");
    expect(alive()).toBe(0);
  });
  it("writes no more than a workspace may hold", async () => {
    const { source } = await git(async ({ hear, say }) => { await hear(); for (let at = 0; at < 5; at++) { say({ type: "ask", what: "write", path: `/workspace/${at}` }, Buffer.alloc(400_000)); await hear(); } say({ type: "result", value: null }); });
    const place = { userId: "u", root: { inside: "/workspace", host: placeOf().host, writable: true }, host: { request: async () => Buffer.alloc(0), waits: () => {} }, mostWritten: 1_000_000 };
    await expect((source.git() as GitRunner)(place, { do: "clone", depth: 50 })).rejects.toThrow("That is larger than a workspace may be (0.0 GB).");
    expect(readdirSync(place.root.host).sort()).toEqual(["0", "1"]);
  });
  it("lets those that talk to a host wait for each other, says so, and holds up nobody else", async () => {
    const go: (() => void)[] = [];
    const { source } = await git(async ({ hear, say }) => { const { message } = await hear(); const isOnline = message.type === "start" && message.git?.do === "clone"; if (isOnline) await new Promise<void>((done) => { go.push(done); }); say({ type: "result", value: isOnline ? null : status }); });
    const run = source.git() as GitRunner, root = { inside: "/workspace", host: placeOf().host, writable: true };
    const told: string[] = [];
    const clone = (name: string) => run({ userId: name, root, host: { request: async () => Buffer.alloc(0), waits: (isWaiting) => { told.push(`${name} ${isWaiting}`); } } }, { do: "clone", depth: 50 });
    const first = clone("ada");
    await vi.waitFor(() => { expect(go).toHaveLength(1); });
    const second = clone("ben");
    await vi.waitFor(() => { expect(told).toEqual(["ben true"]); });
    expect(await run({ userId: "eve", root }, { do: "status" })).toEqual(status);
    expect(go).toHaveLength(1);
    go[0]?.(); await first;
    await vi.waitFor(() => { expect(go).toHaveLength(2); });
    expect(told).toEqual(["ben true", "ben false"]);
    go[1]?.(); await second;
  });
  it("is not there where the check failed", async () => {
    const made = madeUp(async ({ say }) => { say(done("")); });
    const source = builtInSource({ config, mayRun: () => true, whyNoSandbox: () => "", log: () => {}, machine: made.machine });
    await source.check();
    expect(source.git()).toBeUndefined();
  });
});
