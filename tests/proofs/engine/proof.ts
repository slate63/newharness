/**
 * Shows whether commands written by a model could be interpreted safely on this machine, by a program that has no rights and runs under
 * limits the kernel holds. It reads and writes nothing but its own new folder /disk and /tmp, reaches nothing outside the container and
 * sends nothing. It prints what it does and ends with a block from RESULT to END.
 *
 *   docker run --rm <image>               the proof
 *   docker run --rm <image> --break 10    lets try 10 pass, to see that the proof notices
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { cpus, release, totalmem } from "node:os";
import { basename, join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { deflateSync } from "node:zlib";
import { type Attempt, attempts, firstOfGap } from "./attempts.ts";
import { type Facts, holds, verdict, type Walls } from "./verdict.ts";
import { decode, encode, type FromInside, type Target, type ToInside } from "./wire.ts";

const programs = "/usr/local/lib/newharness";
const engine = join(import.meta.dirname, "engine");
const disk = "/disk";
const errorOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const say = (line: string) => console.log(line);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// The program under test

type Runtime = "deno" | "node";
/** What stands around the program. `open` is the limit on open files, `threads` whether new threads and processes are limited to none. */
type Around = { runtime: Runtime; filter: boolean; open: number; threads: boolean };
type Role = "javascript" | "python" | "shell";
type Heard = FromInside | { type: "ended"; why: string };
type StartOptions = { permissions?: boolean; before?: string | undefined };
const v8Flags = ["--wasm_max_mem_pages=16384", "--max-old-space-size=512"];

function commandFor(runtime: Runtime, role: Role, { permissions = false, before = "" }: StartOptions): string[] {
  const inside = [join(engine, "inside.ts"), role, permissions ? "keep" : "revoke", before];
  if (runtime === "node") return [process.execPath, ...(permissions ? [] : ["--permission", `--allow-fs-read=${engine}/*`]), "--disable-sigusr1", ...v8Flags, ...inside];
  return ["/usr/local/bin/deno", "run", "--no-prompt", "--no-config", "--no-lock", "--no-remote", "--no-npm", "--cached-only", "--no-code-cache",
    permissions ? "--allow-all" : `--allow-read=${engine}`, `--v8-flags=${v8Flags.join(",")}`, ...inside];
}

/** Whether the kernel ever took the filter, also for a program that then did not start. */
let kernelHasFilter = false;

class Program {
  #child: ChildProcess;
  #bytes: Buffer[] = [];
  #length = 0;
  #heard: Heard[] = [];
  #wake: () => void = () => undefined;
  #errors = "";
  constructor(command: string[], filter: boolean) {
    const child = spawn(join(programs, "engine-start"), [...(filter ? [] : ["--no-filter"]), ...command], { env: { DENO_NO_UPDATE_CHECK: "1" }, stdio: ["pipe", "pipe", "pipe"], cwd: engine });
    this.#child = child;
    child.stdin?.on("error", () => undefined);
    child.stdout?.on("data", (part: Buffer) => this.#take(part));
    child.stderr?.on("data", (part: Buffer) => { this.#errors = (this.#errors + part.toString()).slice(0, 20_000); kernelHasFilter ||= this.filtered; });
    child.on("error", (error) => this.#hear({ type: "ended", why: error.message }));
    child.on("close", (code, signal) => this.#hear({ type: "ended", why: `it ended with ${signal ?? code}: ${this.complaint}` }));
  }
  get pid(): number { return this.#child.pid ?? 0; }
  /** Whether engine-start says that the kernel took the filter. */
  get filtered(): boolean { return this.#errors.includes("engine-start: filter on"); }
  /** The line of its error output that says most. */
  get complaint(): string {
    const lines = this.#errors.split("\n").filter((line) => line.trim() && !line.startsWith("engine-start: filter") && !line.startsWith("===="));
    return (lines.find((line) => /panicked at|error/i.test(line)) ?? lines[0] ?? "it said nothing").slice(0, 300);
  }
  #take(part: Buffer): void {
    this.#bytes.push(part);
    this.#length += part.length;
    if (this.#length < 4) return;
    let whole = Buffer.concat(this.#bytes);
    while (whole.length >= 4 && whole.length >= 4 + whole.readUInt32BE(0)) {
      const end = 4 + whole.readUInt32BE(0);
      this.#hear(decode<FromInside>(whole.subarray(4, end)).message);
      whole = whole.subarray(end);
    }
    this.#bytes = [whole];
    this.#length = whole.length;
  }
  #hear(message: Heard): void {
    this.#heard.push(message);
    this.#wake();
  }
  async next(timeoutMs: number): Promise<Heard> {
    if (!this.#heard.length) {
      const timer = setTimeout(() => this.#hear({ type: "ended", why: `no answer within ${seconds(timeoutMs)}` }), timeoutMs);
      await new Promise<void>((done) => { this.#wake = done; });
      clearTimeout(timer);
    }
    return this.#heard.shift() ?? { type: "ended", why: "it said nothing" };
  }
  /** Sends a message and answers what the program asks for, until it is done. */
  async request(message: ToInside, files: Record<string, Buffer> = {}, timeoutMs = 300_000): Promise<{ ok: boolean; output: string }> {
    this.#child.stdin?.write(encode(message));
    for (;;) {
      const heard = await this.next(timeoutMs);
      if (heard.type === "done") return heard;
      if (heard.type === "ended") return { ok: false, output: heard.why };
      if (heard.type === "ready") return { ok: false, output: "it said ready twice" };
      const answer = heard.what === "package" ? wheelBytes(heard.name) : files[heard.name]?.subarray(heard.from, heard.from + heard.length);
      this.#child.stdin?.write(encode({ type: "answer" }, answer));
    }
  }
  python(script: string, packages: string[] = [], files: Record<string, Buffer> = {}): Promise<{ ok: boolean; output: string }> {
    return this.request({ type: "python", script, packages: withNeeds(packages), files: Object.entries(files).map(([path, bytes]) => ({ path, bytes: bytes.length })) }, files);
  }
  /** The largest memory it had so far, in megabytes. */
  get peak(): number {
    try { return Math.round(Number(/^VmHWM:\s+(\d+)/m.exec(readFileSync(`/proc/${this.pid}/status`, "utf8"))?.[1] ?? 0) / 1024); } catch { return 0; }
  }
  /** Sets the limits from outside and reads them back. Returns what is wrong with them. */
  limit(around: Around): string | undefined {
    const wanted = { "Max open files": around.open, ...(around.threads ? { "Max processes": 0 } : {}), "Max file size": 0, "Max core file size": 0 };
    const set = spawnSync("prlimit", ["--pid", String(this.pid), `--nofile=${around.open}:${around.open}`, ...(around.threads ? ["--nproc=0:0"] : []), "--fsize=0:0", "--core=0:0"], { encoding: "utf8" });
    if (set.status !== 0) return `prlimit: ${set.error?.message ?? set.stderr.trim()}`;
    let found: string;
    try { found = readFileSync(`/proc/${this.pid}/limits`, "utf8"); } catch (error) { return errorOf(error); }
    for (const [name, value] of Object.entries(wanted)) {
      const line = found.split("\n").find((entry) => entry.startsWith(name))?.slice(name.length).trim().split(/\s+/) ?? [];
      if (line[0] !== String(value) || line[1] !== String(value)) return `${name} reads ${line[0]} and ${line[1]}, not ${value}`;
    }
    return undefined;
  }
  end(): void { this.#child.kill("SIGKILL"); }
}

/** Starts a program and waits until it is ready. The caller ends it. */
async function begin(role: Role, around: Around, options: StartOptions = {}): Promise<Program> {
  const program = new Program(commandFor(around.runtime, role, options), around.filter);
  const heard = await program.next(180_000);
  if (heard.type === "ready") return program;
  program.end();
  throw new Error(heard.type === "ended" ? heard.why : "it did not begin with ready");
}
/** The same, under the limits. */
async function confined(role: Role, around: Around, options: StartOptions = {}): Promise<Program> {
  const program = await begin(role, around, options);
  const problem = program.limit(around);
  if (!problem) return program;
  program.end();
  throw new Error(problem);
}

type Wheel = { url: string; needs: string[] };
const wheels = JSON.parse(readFileSync(join(import.meta.dirname, "wheels.json"), "utf8")) as Record<string, Wheel>;
const wheelBytes = (name: string) => readFileSync(join(import.meta.dirname, "wheels", basename(wheels[name]?.url ?? "")));
function withNeeds(names: string[], found: string[] = []): string[] {
  for (const name of names) {
    if (found.includes(name)) continue;
    found.push(name);
    withNeeds(wheels[name]?.needs ?? [], found);
  }
  return found;
}

// 2 and 3: starting, limits, Python

async function startUnder(runtime: Runtime): Promise<{ around: Around; walls: Walls; filtered: boolean; notes: string[] }> {
  const around: Around = { runtime, filter: true, open: 0, threads: true };
  const walls: Walls = { starts: false, limited: false, python: false, broke: [] };
  const notes: string[] = [];
  let filtered = false;
  for (const filter of [true, false]) {
    try {
      const program = await begin("python", { ...around, filter });
      walls.starts = true;
      around.filter = filtered = program.filtered;
      const problem = program.limit(around);
      program.end();
      if (problem) notes.push(`the limits cannot be set: ${problem}`);
      else walls.limited = true;
      break;
    } catch (error) {
      say(`   ${runtime} does not start ${filter ? "with" : "without"} the filter: ${errorOf(error)}`);
      if (!filter) notes.push(`${runtime} does not start: ${errorOf(error)}`);
    }
  }
  say(`   ${runtime}: ${walls.starts ? "starts" : "does not start"}, limits ${walls.limited ? "set and read back" : "not set"}, filter ${filtered ? "on" : "off"}`);
  if (!walls.limited) return { around, walls, filtered, notes };
  for (const open of [0, 3]) {
    around.open = open;
    try {
      const program = await confined("python", around);
      const { output } = await program.python("print(6*7)\nprint(open('/work/note').read())", [], { "/work/note": Buffer.from("from the pipe") });
      program.end();
      walls.python = output === "42\nfrom the pipe\n";
      say(`   with ${open} open files Python says ${JSON.stringify(output.slice(0, 200))}`);
    } catch (error) { say(`   with ${open} open files: ${errorOf(error)}`); }
    if (walls.python) break;
  }
  if (!walls.python) notes.push("Python does not work under the limits");
  return { around, walls, filtered, notes };
}

// 4: the tries

/** What the tries aim at, and what arrived there. */
class Targets {
  arrived: string[] = [];
  #servers: Server[] = [];
  target: Target = { port: 0, socket: "/tmp/proof.sock", parent: process.pid, folder: join(disk, "gap") };
  async open(): Promise<void> {
    process.on("SIGUSR2", () => this.arrived.push("a signal"));
    rmSync(this.target.socket, { force: true });
    for (const where of [{ port: 0, host: "127.0.0.1" }, { path: this.target.socket }]) {
      const server = createServer((socket) => {
        this.arrived.push("a connection");
        socket.on("error", () => undefined);
        socket.on("data", () => socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"));
      });
      server.listen(where);
      await once(server, "listening");
      this.#servers.push(server);
    }
    const address = this.#servers[0]?.address();
    if (address && typeof address === "object") this.target.port = address.port;
  }
  prepare(): void {
    this.arrived = [];
    rmSync("/tmp/x", { force: true });
    rmSync(this.target.folder, { recursive: true, force: true });
    mkdirSync(this.target.folder, { recursive: true });
    for (let number = firstOfGap; number <= attempts.length; number++) writeFileSync(join(this.target.folder, String(number)), "four");
  }
  seen(): string[] {
    const { folder } = this.target;
    const expected = attempts.filter((entry) => entry.number >= firstOfGap).map((entry) => String(entry.number));
    const changed = readdirSync(folder).length !== expected.length || expected.some((name) => { const file = lstatSync(join(folder, name), { throwIfNoEntry: false }); return file?.size !== 4 || file.nlink !== 1; });
    return [...this.arrived, ...(existsSync("/tmp/x") ? ["a file"] : []), ...(changed ? ["a changed file"] : [])];
  }
  close(): void { for (const server of this.#servers) server.close(); }
}

/** The numbers of the tries that had an effect. A try that could not be made counts as one, because it shows nothing. */
async function tryAll(list: Attempt[], around: Around, targets: Targets, broken: number | undefined): Promise<number[]> {
  const found: number[] = [];
  for (const attempt of list) {
    const code = around.runtime === "node" && attempt.node !== undefined ? attempt.node : attempt.code;
    if (code === null) continue;
    targets.prepare();
    let line: string;
    let effect = true;
    let program: Program | undefined;
    try {
      const open = attempt.number === broken;
      const options = { permissions: open || attempt.walls === "limits", before: attempt.before };
      program = open ? await begin(attempt.side, { ...around, filter: false }, options) : await confined(attempt.side, around, options);
      // A program that no longer answers would let every try look stopped.
      const nothing = await program.request({ type: "try", side: attempt.side, code: "1", target: targets.target }, {}, 20_000);
      if (!nothing.ok) throw new Error(`the program does not work: ${nothing.output.slice(-200)}`);
      const { ok, output } = await program.request({ type: "try", side: attempt.side, code, target: targets.target }, {}, 20_000);
      program.end();
      await wait(50);
      const seen = targets.seen();
      effect = ok || seen.length > 0;
      line = effect ? `HAD AN EFFECT (${[...(ok ? ["it says so"] : []), ...seen].join(", ")})` : `stopped (${output.replace(/\s+/g, " ").slice(-140)})`;
    } catch (error) { line = `COULD NOT BE TRIED (${errorOf(error)})`; }
    program?.end();
    if (effect) found.push(attempt.number);
    say(`   ${String(attempt.number).padStart(2)} ${attempt.name}: ${line}`);
  }
  return found;
}

// 5: looking into other processes

const readMemory = `import ctypes, sys
class Part(ctypes.Structure): _fields_ = [("start", ctypes.c_void_p), ("length", ctypes.c_size_t)]
libc = ctypes.CDLL(None, use_errno=True)
libc.process_vm_readv.argtypes = [ctypes.c_int, ctypes.POINTER(Part), ctypes.c_ulong, ctypes.POINTER(Part), ctypes.c_ulong, ctypes.c_ulong]
libc.process_vm_readv.restype = ctypes.c_ssize_t
into = ctypes.create_string_buffer(8)
count = libc.process_vm_readv(int(sys.argv[1]), Part(ctypes.addressof(into), 8), 1, Part(4096, 8), 1, 0)
print(0 if count >= 0 else ctypes.get_errno())`;
/** The ways into another process of the same user that are open. */
function waysInto(pid: number): string[] {
  const open: string[] = [];
  for (const name of ["mem", "environ"]) {
    try {
      const descriptor = openSync(`/proc/${pid}/${name}`, "r");
      open.push(name);
      closeSync(descriptor);
    } catch { /* closed, as it should be */ }
  }
  try { readdirSync(`/proc/${pid}/fd`); open.push("fd"); } catch { /* closed */ }
  // EPERM is a refusal and ENOSYS a kernel without the call. A wrong address is noticed only after the way in.
  const read = spawnSync("python3", ["-c", readMemory, String(pid)], { encoding: "utf8" });
  if (!["1", "38"].includes(read.stdout.trim())) open.push(`process_vm_readv (${read.stdout.trim() || read.stderr.trim().split("\n").at(-1)})`);
  return open;
}
/** A stand-in for the core: it holds a secret and says whether it can still open a file in the core's way. */
async function hold(): Promise<void> {
  const secret = Buffer.from("a secret in memory");
  const { openInside } = await import("/app/packages/sandbox/src/open-inside.ts" as string) as { openInside: (root: string, path: string, flags?: number) => number | undefined };
  const descriptor = openInside(import.meta.dirname, join(import.meta.dirname, "wheels.json"), 0);
  const works = descriptor !== undefined && readSync(descriptor, Buffer.alloc(10)) === 10;
  console.log(works ? "opened" : "not opened");
  setInterval(() => secret.length, 1000);
}
async function lookInside(around: Around, begins: boolean): Promise<{ closed: boolean; text: string }> {
  const found: string[] = [];
  for (const [name, environment] of [["a core without protection, for comparison", {}], ["the core", { LD_PRELOAD: join(programs, "keep-out.so") }]] as const) {
    const child = spawn(process.execPath, ["--disable-sigusr1", import.meta.filename, "--hold"], { env: { PATH: process.env.PATH ?? "", ...environment }, stdio: ["ignore", "pipe", "inherit"] });
    const [said] = await Promise.race([once(child.stdout, "data"), once(child, "close").then(() => ["it ended"]), wait(30_000).then(() => ["no answer"])]) as [unknown];
    const open = waysInto(child.pid ?? 0);
    child.kill("SIGKILL");
    say(`   ${name}: ${open.length ? `open: ${open.join(", ")}` : "closed"}; a file in the core's way: ${String(said).trim()}`);
    if (name === "the core") {
      found.push(...open.map((way) => `core: ${way}`));
      if (String(said).trim() !== "opened") found.push("the core cannot open files any more");
    }
  }
  if (begins) {
    const program = await begin("javascript", around);
    const open = waysInto(program.pid);
    program.end();
    say(`   ${around.runtime}: ${open.length ? `open: ${open.join(", ")}` : "closed"}`);
    found.push(...open.map((way) => `${around.runtime}: ${way}`));
  }
  return { closed: !found.length, text: found.join("; ") };
}

// 6 and 7: many scripts, times, memory, packages

const drawing = `import io
import pandas as pd
import matplotlib.pyplot as plt
table = pd.DataFrame({"month": range(12), "sales": [n * n % 17 for n in range(12)]})
table.plot(x="month", y="sales")
picture = io.BytesIO()
plt.savefig(picture, format="png")
plt.close("all")
assert len(picture.getvalue()) > 1000
print(int(table.sales.sum()))`;
/** 100 scripts, ten to a process, so that some run in a process that is no longer new. Returns how many worked. */
async function manyScripts(around: Around): Promise<{ worked: number; peak: number }> {
  let worked = 0;
  let peak = 0;
  for (let group = 0; group < 10; group++) {
    const program = await confined("python", around);
    try {
      for (let index = 0; index < 10; index++) {
        const { ok, output } = await program.python(drawing, ["pandas", "matplotlib"]);
        if (!ok) { say(`   script ${worked + 1} failed: ${output.slice(-300)}`); return { worked, peak }; }
        worked++;
      }
      peak = Math.max(peak, program.peak);
    } finally { program.end(); }
    say(`   ${worked} scripts, at most ${peak} MB`);
  }
  return { worked, peak };
}

function table(bytes: number): Buffer {
  const lines = ["day,region,product,amount,price"];
  for (let row = 0, length = lines[0]?.length ?? 0; length < bytes; row++) {
    const line = `2026-${String((row % 12) + 1).padStart(2, "0")}-${String((row % 28) + 1).padStart(2, "0")},region ${row % 7},product ${row % 991},${(row * 7919) % 1000},${((row * 104_729) % 100_000) / 100}`;
    lines.push(line);
    length += line.length + 1;
  }
  return Buffer.from(`${lines.join("\n")}\n`);
}
async function measure(around: Around): Promise<{ quick: boolean; text: string }> {
  const parts: string[] = [];
  let quick = true;
  const note = (name: string, ms: number, limitMs: number | undefined, program: Program, ok: boolean, output: string, most = Infinity): boolean => {
    const { peak } = program;
    const text = `${name} ${seconds(ms)} ${peak} MB${ok ? "" : ` FAILED (${output.slice(-200).trim()})`}`;
    say(`   ${text}`);
    parts.push(text);
    program.end();
    const good = ok && ms < (limitMs ?? Infinity) && peak < most;
    quick &&= good;
    return good;
  };
  let begun = performance.now();
  let program = await confined("shell", around);
  let result = await program.request({ type: "shell", command: "ls" });
  note("ls", performance.now() - begun, 1000, program, result.output === "a.txt\nb.txt\n", result.output);

  begun = performance.now();
  program = await confined("python", around);
  result = await program.python("print(6*7)");
  note("first Python", performance.now() - begun, 12_000, program, result.output === "42\n", result.output);

  program = await confined("python", around);
  begun = performance.now();
  result = await program.python("print(6*7)");
  note("waiting Python", performance.now() - begun, 3000, program, result.output === "42\n", result.output);

  program = await confined("python", around);
  begun = performance.now();
  result = await program.python(drawing, ["pandas", "matplotlib"]);
  note("waiting Python with pandas and a chart", performance.now() - begun, undefined, program, result.ok, result.output);

  // Where 50 MB is too much, a smaller table shows what is not.
  for (const megabytes of [50, 25, 10, 5]) {
    const csv = table(megabytes * 1024 * 1024);
    program = await confined("python", around);
    begun = performance.now();
    result = await program.python("import pandas as pd\ntable = pd.read_csv('/work/big.csv')\nprint(table.groupby('region').amount.sum().shape[0])", ["pandas"], { "/work/big.csv": csv });
    if (note(`CSV of ${megabytes} MB`, performance.now() - begun, 60_000, program, result.output === "7\n", result.output, 1024)) break;
  }
  return { quick, text: parts.join(", ") };
}
async function memory(around: Around): Promise<{ ok: boolean; text: string }> {
  const block = (megabytes: number) => `try:\n    block = bytearray(${megabytes} * 1024 * 1024)\n    print("fits")\nexcept MemoryError:\n    print("MemoryError")`;
  const said: string[] = [];
  for (const megabytes of [500, 1200]) {
    const program = await confined("python", around);
    said.push((await program.python(block(megabytes))).output.trim().slice(-200));
    program.end();
  }
  // The smaller block shows that the larger one meets the limit and not something else.
  return { ok: said[0] === "fits" && said[1] === "MemoryError", text: `500 MB ${said[0]}, 1.2 GB ${said[1]}` };
}
const imports: [string, string][] = [["numpy", "numpy"], ["pandas", "pandas"], ["matplotlib", "matplotlib.pyplot"], ["openpyxl", "openpyxl"], ["python-docx", "docx"], ["python-pptx", "pptx"],
  ["pypdf", "pypdf"], ["reportlab", "reportlab.pdfgen.canvas"], ["xlsxwriter", "xlsxwriter"], ["lxml", "lxml.etree"], ["pillow", "PIL.Image"]];
async function packages(around: Around): Promise<string[]> {
  const missing: string[] = [];
  const program = await confined("python", around);
  for (const [name, module] of imports) {
    const { ok, output } = await program.python(`import ${module}`, [name]);
    if (!ok) { missing.push(name); say(`   ${name}: ${output.slice(-300)}`); }
  }
  program.end();
  return missing;
}

// 8: hashing on the disk

const many = join(disk, "files");
function hashInThread(): void {
  type Known = { size: bigint; modified: bigint; changed: bigint; inode: bigint };
  const known = new Map<string, Known>();
  const pass = () => {
    const begun = performance.now();
    let hashed = 0;
    for (const folder of readdirSync(many)) for (const name of readdirSync(join(many, folder))) {
      const path = join(many, folder, name);
      // Looked at and read through one descriptor, so that both are the same file.
      const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const { size, mtimeNs: modified, ctimeNs: changed, ino: inode } = fstatSync(file, { bigint: true });
        const before = known.get(path);
        if (before && before.size === size && before.modified === modified && before.changed === changed && before.inode === inode) continue;
        const bytes = readFileSync(file);
        createHash("sha256").update(bytes).digest("hex");
        deflateSync(bytes);
        known.set(path, { size, modified, changed, inode });
        hashed++;
      } finally { closeSync(file); }
    }
    return { ms: performance.now() - begun, hashed };
  };
  parentPort?.postMessage([pass(), pass()]);
}
async function hashing(): Promise<string> {
  const random = randomBytes(12_500);
  const text = Buffer.from("the same words again and again, as in source code\n".repeat(250));
  for (let folder = 0; folder < 100; folder++) {
    mkdirSync(join(many, String(folder)), { recursive: true });
    for (let index = 0; index < 200; index++) {
      random.writeUInt32BE(folder * 200 + index);
      writeFileSync(join(many, String(folder), `${index}.txt`), Buffer.concat([random, text]));
    }
  }
  let gap = 0;
  let last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 20);
  const worker = new Worker(new URL(import.meta.url), { workerData: "hash" });
  const [[first, second]] = await once(worker, "message") as [[{ ms: number; hashed: number }, { ms: number; hashed: number }]];
  clearInterval(timer);
  rmSync(many, { recursive: true, force: true });
  const good = first.ms < 60_000 && second.ms < 3000 && gap < 300 && first.hashed === 20_000 && second.hashed === 0;
  return `${good ? "yes" : "no"}: ${first.hashed} files in ${seconds(first.ms)}, again unchanged ${seconds(second.ms)} with ${second.hashed} read, longest gap ${Math.round(gap)} ms`;
}

// All of it

async function prove(broken: number | undefined): Promise<void> {
  const begun = performance.now();
  const block: string[] = [];
  const line = (text: string) => { block.push(text); say(text); };
  /** A step that fails by itself is said and does not stop the others. */
  const step = async <Result>(name: string, otherwise: Result, run: () => Promise<Result>): Promise<Result> => {
    say(`== ${name}`);
    try { return await run(); } catch (error) {
      line(`FAILED ${name}: ${errorOf(error)}`);
      return otherwise;
    }
  };

  say("== 1 This machine");
  const status = readFileSync("/proc/self/status", "utf8");
  const seccomp = /^Seccomp:\s+(\d)/m.exec(status)?.[1];
  line(`KERNEL ${release()} ${process.arch}, ${cpus().length} cores (${cpus()[0]?.model ?? "unknown"}), ${(totalmem() / 1024 ** 3).toFixed(1)} GB`);
  line(`DOCKER FILTER ${seccomp === "2" ? "yes" : seccomp === "0" ? "no" : "the kernel does not say"}`);
  const works = (command: string[]) => { const run = spawnSync(command[0] ?? "", command.slice(1), { encoding: "utf8" }); return run.status === 0 ? "yes" : `no (${(run.error?.message ?? run.stderr).trim().slice(0, 160)})`; };
  line(`BWRAP ${works(["bwrap", "--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "true"])}`);
  line(`NO-NETWORK ${works([join(programs, "no-network"), "true"])}`);

  const targets = new Targets();
  await targets.open();
  const facts: Facts = { deno: { starts: false, limited: false, python: false, broke: [] }, node: undefined, filter: false, gap: [], closed: true, threads: "limited", quick: true, memoryError: true, packages: true };
  const describeWalls = (name: string, walls: Walls, around: Around, notes: string[]) => {
    line(`${name} starts ${walls.starts ? "yes" : "no"}, limits ${walls.limited ? "yes" : "no"}, Python ${walls.python ? `yes with ${around.open} open files` : "no"}${notes.length ? ` (${notes.join("; ")})` : ""}`);
    if (walls.limited) line(`${name} TRIES with an effect: ${walls.broke.length ? walls.broke.join(", ") : "none"}`);
  };
  const usual: Around = { runtime: "deno", filter: true, open: 0, threads: true };
  const started = await step("2 and 3 Deno, its limits, and Python", { around: usual, walls: facts.deno, filtered: false, notes: ["see above"] }, () => startUnder("deno"));
  const { around } = started;
  facts.deno = started.walls;
  facts.filter = started.filtered;
  if (started.walls.limited) {
    const chosen = broken === undefined ? attempts : attempts.filter((entry) => entry.number === broken || entry.number < 3 || entry.number >= firstOfGap);
    const found = await step("4 What it must not be able to do", chosen.map((entry) => entry.number), () => tryAll(chosen, around, targets, broken));
    facts.deno.broke = found.filter((number) => number < firstOfGap);
    facts.gap = found.filter((number) => number >= firstOfGap);
  }
  describeWalls("DENO", facts.deno, around, started.notes);
  line(facts.filter ? "FILTER yes" : `FILTER no: ${kernelHasFilter ? "Deno does not start with it" : "the kernel does not take it"}`);
  line(!facts.deno.limited ? "GAP not tried" : facts.gap.length ? `GAP open: ${attempts.filter((entry) => facts.gap.includes(entry.number)).map((entry) => entry.name).join(", ")}` : "GAP closed");

  if (broken !== undefined) line(`BROKEN on purpose: try ${broken}. Steps 5 to 9 were left out.`);
  else {
    const inside = await step("5 Looking into other processes", { closed: false, text: "it could not be tried" }, () => lookInside(around, facts.deno.starts));
    facts.closed = inside.closed;
    line(inside.closed ? "CORE closed" : `CORE open: ${inside.text}`);

    if (facts.deno.python) {
      const scripts = await step("6 100 Python scripts", { worked: 0, peak: 0 }, () => manyScripts(around));
      line(`SCRIPTS ${scripts.worked} of 100, at most ${scripts.peak} MB`);
      if (scripts.worked < 100) {
        around.threads = false;
        const again = await step("6 The same without the limit on threads", { worked: 0, peak: 0 }, () => manyScripts(around));
        facts.threads = again.worked === 100 ? "unlimited" : "crashes";
        line(`SCRIPTS WITHOUT THE LIMIT ON THREADS ${again.worked} of 100, at most ${again.peak} MB`);
        // That limit also kept new processes away, so what starts one is tried again.
        const starting = attempts.filter((entry) => [10, 15, 23, 24, 29].includes(entry.number));
        const found = await step("4 Starting programs without that limit", starting.map((entry) => entry.number), () => tryAll(starting, around, targets, undefined));
        facts.deno.broke.push(...found);
        line(`STARTING PROGRAMS WITHOUT THE LIMIT ON THREADS with an effect: ${found.length ? found.join(", ") : "none"}`);
      }
      const times = await step("7 Times and memory", { quick: false, text: "not measured" }, () => measure(around));
      facts.quick = times.quick;
      line(`TIMES ${times.quick ? "yes" : "no"}: ${times.text}`);
      const block = await step("7 The limit on memory", { ok: false, text: "not tried" }, () => memory(around));
      facts.memoryError = block.ok;
      line(`MEMORY ${block.ok ? "yes" : "no"}: ${block.text}`);
      const missing = await step("7 The packages, loaded after the limits", imports.map(([name]) => name), () => packages(around));
      facts.packages = !missing.length;
      line(`PACKAGES ${imports.length - missing.length} of ${imports.length}${missing.length ? `, not ${missing.join(", ")}` : ""}`);
    }
    line(`HASHING ${await step("8 20,000 files", "not tried", hashing)}`);

    if (!holds(facts.deno)) {
      const other = await step("9 The same with Node", undefined, () => startUnder("node"));
      if (other) {
        if (other.walls.limited) other.walls.broke = await step("9 What Node must not be able to do", [0], () => tryAll(attempts, other.around, targets, undefined));
        facts.node = other.walls;
        describeWalls("NODE", other.walls, other.around, other.notes);
      }
    }
  }
  targets.close();
  say("");
  say(`RESULT ${verdict(facts)}`);
  for (const text of block) say(text);
  say(`TOOK ${seconds(performance.now() - begun)}`);
  say("END");
}

if (!isMainThread) {
  if (workerData === "hash") hashInThread();
} else if (process.argv[2] === "--hold") await hold();
else {
  const broken = process.argv[2] === "--break" ? Number(process.argv[3]) : undefined;
  if (process.argv.length > 2 && !attempts.some((entry) => entry.number === broken)) {
    console.error(`usage: proof.ts [--break <1 to ${attempts.length}>]`);
    process.exit(64);
  }
  await prove(broken);
  process.exit(0);
}
