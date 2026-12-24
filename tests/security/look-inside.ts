/**
 * Whether one process of the server can look into another of the same user. A program of its own, because the look has to come from where
 * the other one runs: `core`, `open` (the same without protection, for comparison) or `database`. Prints one line of JSON.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keptOut } from "../../apps/server/src/confine.ts";
import { createDatabase, preparePostgres, startPostgres, stopPostgres } from "../../apps/server/src/postgres.ts";
import { openFiles } from "../../packages/core/src/workspace/files.ts";
import { openInside, runSandboxed } from "../../packages/sandbox/src/index.ts";

const readMemory = `import ctypes, sys
class Part(ctypes.Structure): _fields_ = [("start", ctypes.c_void_p), ("length", ctypes.c_size_t)]
libc = ctypes.CDLL(None, use_errno=True)
libc.process_vm_readv.argtypes = [ctypes.c_int, ctypes.POINTER(Part), ctypes.c_ulong, ctypes.POINTER(Part), ctypes.c_ulong, ctypes.c_ulong]
libc.process_vm_readv.restype = ctypes.c_ssize_t
into = ctypes.create_string_buffer(8)
count = libc.process_vm_readv(int(sys.argv[1]), Part(ctypes.addressof(into), 8), 1, Part(4096, 8), 1, 0)
print(0 if count >= 0 else ctypes.get_errno())`;

/** What each way into a process gives: the error, or "open". */
export function waysInto(pid: number): Record<string, string> {
  const found: Record<string, string> = {};
  const attempt = (name: string, act: () => void) => { try { act(); found[name] = "open"; } catch (error) { found[name] = (error as NodeJS.ErrnoException).code ?? String(error); } };
  for (const name of ["mem", "environ"]) attempt(name, () => { closeSync(openSync(`/proc/${pid}/${name}`, "r")); });
  attempt("fd", () => { readdirSync(`/proc/${pid}/fd`); });
  const read = spawnSync("python3", ["-c", readMemory, String(pid)], { encoding: "utf8" });
  // A wrong address is noticed only after the way in, so every other error means that it is open.
  found.process_vm_readv = read.stdout.trim() === "1" ? "EPERM" : `open: ${read.stdout.trim()}${read.stderr}`;
  return found;
}
export const closed = { mem: "EACCES", environ: "EACCES", fd: "EACCES", process_vm_readv: "EPERM" };

/** A stand-in for the core: does what the core does with files and commands, says how that went, and waits. */
async function hold(): Promise<void> {
  const folder = mkdtempSync("/data/kept-out-");
  await openFiles(folder, { caller: "model" }).writeBytes("a/b.txt", Buffer.from("written"));
  const descriptor = openInside(folder, join(folder, "a/b.txt"), 0);
  const bytes = Buffer.alloc(7);
  if (descriptor !== undefined) readSync(descriptor, bytes);
  const ran = await runSandboxed({ mounts: [{ host: folder, inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" }, ["/bin/sh", "-c", "echo ok; cat a/b.txt"], { timeoutMs: 20_000 });
  console.log(JSON.stringify({ file: bytes.toString(), ran: ran.output }));
  setInterval(() => undefined, 1000);
}

async function look(command: string[]): Promise<object> {
  const [program = "", ...args] = command;
  const child = spawn(program, args, { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env.PATH ?? "" } });
  const [said] = await Promise.race([once(child.stdout, "data"), once(child, "close").then(() => ["{}"])]) as [unknown];
  try { return { works: JSON.parse(String(said)) as unknown, ways: waysInto(child.pid ?? 0) }; } finally { child.kill("SIGKILL"); }
}

async function database(): Promise<object> {
  const at = mkdtempSync(join(tmpdir(), "kept-out-"));
  const [folder, runDir] = [join(at, "database"), join(at, "run")];
  mkdirSync(folder);
  const place = { folder, runDir, programs: "/usr/lib/postgresql/18/bin" };
  const prepared = await preparePostgres(place);
  if (!prepared.ok) return { refused: prepared.reason };
  const child = startPostgres(prepared);
  const pid = child.pid ?? 0;
  try {
    const works = await createDatabase(place, prepared.env, () => child.exitCode !== null);
    const helpers = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(" ").map(Number);
    // One that served the question just asked may end meanwhile, and shows nothing.
    const looked = [pid, ...helpers].map((each) => ({ ways: waysInto(each), there: existsSync(`/proc/${each}/status`) }));
    return { works, ways: looked.filter(({ there }) => there).map(({ ways }) => ways) };
  } finally { await stopPostgres(child); }
}

if (import.meta.main) {
  const [what] = process.argv.slice(2);
  if (what === "hold") await hold();
  else {
    const held = [import.meta.filename, "hold"];
    console.log(JSON.stringify(what === "database" ? await database() : await look(what === "core" ? keptOut(held) : [process.execPath, ...held])));
  }
}
