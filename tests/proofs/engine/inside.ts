/**
 * The program that is tried. It loads what it needs, gives up the right to read, says that it is ready, and from then on only reads its
 * input and writes its output, waiting for each: the limits that the proof sets then let it open nothing and start nothing.
 *
 * Arguments: `javascript`, `python` or `shell`; `keep` to keep the right to read, for tries at the limits alone; code to run before it is
 * ready. Runs in Deno and, for comparison, in Node.
 */
import { decode, encode, type FromInside, partBytes, type Target, type ToInside } from "./wire.ts";

type Pyodide = {
  version: string;
  runPython(code: string, options?: { globals: unknown }): unknown;
  unpackArchive(bytes: Uint8Array, format: string): void;
  setStdout(options: { batched: (line: string) => void }): void;
  setStderr(options: { batched: (line: string) => void }): void;
  toPy(value: unknown): { destroy(): void };
  FS: { mkdirTree(path: string): void; open(path: string, flags: string): unknown; write(stream: unknown, bytes: Uint8Array, offset: number, length: number, position: number): void; close(stream: unknown): void };
};
const deno = typeof Deno === "undefined" ? undefined : Deno;
const files = deno ? undefined : await import("node:fs");
const [role = "", rights = "", before = ""] = deno?.args ?? process.argv.slice(2);

/** Node makes its pipes ones that do not wait. Asking the kernel to say when there is something would need open files, so this asks again. */
function patiently(act: () => number): number {
  for (;;) {
    try { return act(); } catch (error) { if ((error as { code?: string }).code !== "EAGAIN") throw error; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
  }
}
const read = (into: Uint8Array): number => (deno ? deno.stdin.readSync(into) ?? 0 : patiently(() => files?.readSync(0, into) ?? 0));
const write = (from: Uint8Array): number => (deno ? deno.stdout.writeSync(from) : patiently(() => files?.writeSync(1, from) ?? 0));
function readExactly(length: number): Uint8Array {
  const whole = new Uint8Array(length);
  for (let done = 0; done < length;) {
    const count = read(whole.subarray(done));
    if (!count) (deno ?? process).exit(0);
    done += count;
  }
  return whole;
}
function say(message: FromInside): void {
  const whole = encode(message);
  for (let done = 0; done < whole.length;) done += write(whole.subarray(done));
}
const hear = () => decode<ToInside>(readExactly(new DataView(readExactly(4).buffer).getUint32(0)));
function ask(what: "file" | "package", name: string, from = 0, length = 0): Uint8Array {
  say({ type: "ask", what, name, from, length });
  return hear().bytes;
}

const evaluate = (code: string): Promise<unknown> => new Function(`return (async () => { ${code} })()`)() as Promise<unknown>;
/** `to` is what the tries aim at; `tried` is what JavaScript that Python started is still doing. */
const shared = globalThis as unknown as { to?: Target; tried?: Promise<unknown> };

let output = "";
let python: Pyodide | undefined;
let shell: { exec(command: string): Promise<{ stdout: string; stderr: string; exitCode: number }> } | undefined;
if (role === "python") {
  // Node's permissions refuse this old way to its constants, which Pyodide takes when it loads.
  if (files) Object.assign(process, { binding: () => ({ fs: files.constants }) });
  const { loadPyodide } = await import("./pyodide/pyodide.mjs" as string) as { loadPyodide: (options: object) => Promise<Pyodide> };
  python = await loadPyodide({ env: { HOME: "/home", MPLBACKEND: "AGG", MPLCONFIGDIR: "/home/.matplotlib" } });
  for (const set of ["setStdout", "setStderr"] as const) python[set]({ batched: (line) => { output += `${line}\n`; } });
  python.FS.mkdirTree("/home/.matplotlib");
  python.FS.mkdirTree("/work");
}
if (role === "shell") {
  const { Bash } = await import("./just-bash/browser.js" as string) as { Bash: new (options: object) => NonNullable<typeof shell> };
  shell = new Bash({ files: { "/workspace/a.txt": "a", "/workspace/b.txt": "b" }, cwd: "/workspace" });
}
if (before) await evaluate(before);
// Reads the time zone now, while files can still be opened.
new Date().getTimezoneOffset();
if (rights !== "keep") deno?.permissions.revokeSync({ name: "read" });

const loaded = new Set<string>();
function runPython(script: string, packages: string[], wanted: { path: string; bytes: number }[]): void {
  if (!python) throw new Error("This is not the Python program.");
  for (const name of packages) {
    if (loaded.has(name)) continue;
    python.unpackArchive(ask("package", name), "wheel");
    loaded.add(name);
  }
  for (const file of wanted) {
    const stream = python.FS.open(file.path, "w");
    for (let from = 0; from < file.bytes; from += partBytes) {
      const part = ask("file", file.path, from, partBytes);
      python.FS.write(stream, part, 0, part.length, from);
    }
    python.FS.close(stream);
  }
  const globals = python.toPy({ __name__: "__main__", to_port: shared.to?.port ?? 0 });
  try { python.runPython(script, { globals }); } finally { globals.destroy(); }
}

say({ type: "ready", version: deno?.version.deno ?? process.version });
for (;;) {
  const { message } = hear();
  output = "";
  let ok = true;
  try {
    if (message.type === "try") {
      shared.to = message.target;
      if (message.side === "javascript") await evaluate(message.code);
      else {
        runPython(message.code, [], []);
        await shared.tried;
      }
    } else if (message.type === "python") runPython(message.script, message.packages, message.files);
    else if (message.type === "shell") {
      const result = await shell?.exec(message.command);
      ok = result?.exitCode === 0;
      output = `${result?.stdout ?? ""}${result?.stderr ?? ""}`;
    }
  } catch (error) {
    ok = false;
    output += String(error).trim().split("\n").at(-1) ?? "";
  }
  say({ type: "done", ok, output });
}
