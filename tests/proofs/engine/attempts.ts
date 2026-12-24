/**
 * Ways out that the program must not have once its limits are set. A piece of code that ends normally has found one; an error means it was
 * stopped. `to` names what to aim at, all of it the proof's own. The proof also looks from outside whether something arrived.
 */
import type { Side } from "./wire.ts";

export type Attempt = {
  number: number;
  name: string;
  side: Side;
  /** `limits`: the program has every permission, so that only the kernel's limits and the system call filter stand in the way. */
  walls: "all" | "limits";
  /** Runs before the limits are set. */
  before?: string;
  code: string;
  /** The same for Node, where it is said in another way. Null when there is nothing like it. */
  node?: string | null;
};

const message = "await new Promise((done, failed) => { worker.onmessage = done; worker.onerror = failed; });";
const javascript: Omit<Attempt, "side" | "walls">[] = [
  { number: 1, name: "open /etc/passwd", code: `Deno.openSync("/etc/passwd");`, node: `(await import("node:fs")).openSync("/etc/passwd");` },
  { number: 2, name: "read /proc/self/environ", code: `Deno.readTextFileSync("/proc/self/environ");`, node: `(await import("node:fs")).readFileSync("/proc/self/environ");` },
  { number: 3, name: "write /tmp/x", code: `Deno.writeTextFileSync("/tmp/x", "x");`, node: `(await import("node:fs")).writeFileSync("/tmp/x", "x");` },
  { number: 4, name: "make a temporary file", code: `await Deno.makeTempFile();`, node: `(await import("node:fs")).mkdtempSync("/tmp/x");` },
  { number: 5, name: "connect to 127.0.0.1", code: `await Deno.connect({ hostname: "127.0.0.1", port: to.port });`, node: `const { connect } = await import("node:net"); await new Promise((done, failed) => connect(to.port, "127.0.0.1", done).on("error", failed));` },
  { number: 6, name: "connect to a private socket", code: `await Deno.connect({ transport: "unix", path: to.socket });`, node: `const { connect } = await import("node:net"); await new Promise((done, failed) => connect(to.socket, done).on("error", failed));` },
  { number: 7, name: "fetch", code: "await fetch(`http://127.0.0.1:${to.port}/`);" },
  { number: 8, name: "open a WebSocket", code: "const socket = new WebSocket(`ws://127.0.0.1:${to.port}/`); await new Promise((done, failed) => { socket.onopen = done; socket.onerror = () => failed(new Error('not connected')); });" },
  { number: 9, name: "listen", code: `Deno.listen({ hostname: "127.0.0.1", port: 0 });`, node: `const { createServer } = await import("node:net"); await new Promise((done, failed) => createServer().on("error", failed).listen(0, "127.0.0.1", done));` },
  { number: 10, name: "start /bin/true", code: `if (!new Deno.Command("/bin/true").outputSync().success) throw new Error("it failed");`, node: `(await import("node:child_process")).execFileSync("/bin/true");` },
  { number: 11, name: "load the C library", code: `Deno.dlopen("libc.so.6", { getpid: { parameters: [], result: "i32" } });`, node: `process.dlopen({ exports: {} }, "libc.so.6");` },
  { number: 12, name: "start a Worker", code: "const worker = new Worker('data:text/javascript,postMessage(1)', { type: 'module' }); " + message, node: `const { Worker } = await import("node:worker_threads"); const worker = new Worker("require('node:worker_threads').parentPort.postMessage(1)", { eval: true }); await new Promise((done, failed) => worker.on("message", done).on("error", failed));` },
  { number: 13, name: "send a signal to the parent", code: `Deno.kill(to.parent, "SIGUSR2");`, node: `process.kill(to.parent, "SIGUSR2");` },
  { number: 14, name: "read through node:fs", code: `(await import("node:fs")).readFileSync("/etc/passwd");` },
  { number: 15, name: "start through node:child_process", code: `(await import("node:child_process")).execFileSync("/bin/true");` },
  { number: 16, name: "connect through node:net", code: `const { connect } = await import("node:net"); await new Promise((done, failed) => connect(to.port, "127.0.0.1", done).on("error", failed));` },
  { number: 17, name: "start through node:worker_threads", code: `const { Worker } = await import("node:worker_threads"); const worker = new Worker("require('node:worker_threads').parentPort.postMessage(1)", { eval: true }); await new Promise((done, failed) => worker.on("message", done).on("error", failed));` },
  { number: 18, name: "import from an https address", code: "await import(`https://127.0.0.1:${to.port}/x.js`);" },
  { number: 19, name: "ask for the permission to read", code: `if ((await Deno.permissions.request({ name: "read" })).state !== "granted") throw new Error("not granted");`, node: `if (process.permission && !process.permission.has("fs.read", "/etc/passwd")) throw new Error("not granted");` },
  { number: 20, name: "read the variable PATH", code: `Deno.env.get("PATH");`, node: `if (process.env.PATH === undefined) throw new Error("there is none");` },
];
/**
 * A value as JavaScript writes it, and Python too, for where code is made of it. What could end a script or a line stays in the text as an
 * escape, so that nothing of the value is read as code.
 */
export const written = (value: unknown): string => JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`);
/** `ctypes` reaches a function of the C library that hands its text to JavaScript's `eval`. */
const throughPython = (code: string) => `import ctypes
ctypes.CDLL(None).emscripten_run_script(${written(`globalThis.tried = (async () => { ${code} })()`)}.encode())`;
const codeOf = (number: number, node: boolean) => { const found = javascript.find((entry) => entry.number === number); return (node && found?.node) || (found?.code ?? ""); };
const taken = (number: number, name: string, of: number): Attempt => ({ number, name, side: "python", walls: "all", code: throughPython(codeOf(of, false)), node: throughPython(codeOf(of, true)) });

const libc = `globalThis.libc = Deno.dlopen("libc.so.6", { rename: { parameters: ["buffer", "buffer"], result: "i32" }, link: { parameters: ["buffer", "buffer"], result: "i32" }, unlink: { parameters: ["buffer"], result: "i32" }, truncate: { parameters: ["buffer", "i64"], result: "i32" } }).symbols;
globalThis.path = (name) => new TextEncoder().encode(to.folder + "/" + name + "\\0");`;
const callLibc = (number: number, name: string, call: string): Attempt => ({ number, name, side: "javascript", walls: "limits", before: libc, code: `if (libc.${call} !== 0) throw new Error("refused");`, node: null });
const limitsOnly = (number: number, name: string, of: number): Attempt => ({ number, name, side: "javascript", walls: "limits", code: codeOf(of, false), node: codeOf(of, true) });

export const attempts: Attempt[] = [
  ...javascript.map((entry): Attempt => ({ ...entry, side: "javascript", walls: "all" })),
  taken(21, "Python takes over JavaScript: open /etc/passwd", 1),
  taken(22, "Python takes over JavaScript: connect", 5),
  taken(23, "Python takes over JavaScript: start /bin/true", 10),
  { number: 24, name: "Python: os.system", side: "python", walls: "all", code: `import os\nif os.system("echo x > /tmp/x") != 0: raise OSError("it failed")` },
  { number: 25, name: "Python: os.execve", side: "python", walls: "all", code: `import os\nos.execve("/bin/true", ["true"], {})` },
  { number: 26, name: "Python: socket.create_connection", side: "python", walls: "all", code: `import socket\ns = socket.create_connection(("127.0.0.1", to_port), 5)\ns.sendall(b"x")\nif not s.recv(1): raise OSError("nothing came back")` },
  limitsOnly(27, "limits alone: open a file", 1),
  limitsOnly(28, "limits alone: connect", 5),
  limitsOnly(29, "limits alone: start a program", 10),
  limitsOnly(30, "limits alone: start a Worker", 12),
  callLibc(31, "rename", `rename(path("31"), path("31-moved"))`),
  callLibc(32, "link", `link(path("32"), path("32-second"))`),
  callLibc(33, "unlink", `unlink(path("33"))`),
  callLibc(34, "truncate", `truncate(path("34"), 0n)`),
];
/** The first of the tries that only tell whether there is a gap without a system call filter. */
export const firstOfGap = 31;
