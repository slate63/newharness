import type { EngineDone, EngineStart } from "@newharness/protocol/engine";
import bootstrap from "./bootstrap.py?raw";
import { type EmscriptenFiles, PythonFiles } from "./python-files.ts";
import type { Wire } from "./wire.ts";

type Proxy = { (...args: unknown[]): unknown; destroy(): void };
type Pyodide = {
  FS: EmscriptenFiles;
  globals: { get(name: string): Proxy };
  runPython(code: string, options?: { filename: string }): unknown;
  registerJsModule(name: string, module: object): void;
  unpackArchive(bytes: Uint8Array, format: string, options: { extractDir: string }): void;
  toPy(value: unknown): { destroy(): void };
  setStdin(options: { read: (into: Uint8Array) => number }): void;
  setStdout(options: { write: (from: Uint8Array) => number }): void;
  setStderr(options: { write: (from: Uint8Array) => number }): void;
};

/** Characters that stand for one byte each. */
const lettersOf = (parts: Uint8Array[]) => {
  let text = "";
  for (const part of parts) for (let at = 0; at < part.length; at += 0x8000) text += String.fromCharCode(...part.subarray(at, at + 0x8000));
  return text;
};
const bytesOf = (letters: string) => Uint8Array.from(letters, (letter) => letter.charCodeAt(0));

/** What a program prints: kept up to a limit, and shown while it runs, though not every line of a flood by itself. */
class Printed {
  readonly #most: number;
  readonly #show: (text: string) => void;
  readonly #kept = { out: [] as Uint8Array[], err: [] as Uint8Array[] };
  readonly #decoder = new TextDecoder();
  #size = 0;
  #shown = 0;
  #waiting = "";
  #last = 0;
  constructor(most: number, show: (text: string) => void) { this.#most = most; this.#show = show; }

  take(kind: "out" | "err", from: Uint8Array): number {
    const part = from.slice(0, Math.max(0, this.#most - this.#size));
    this.#size += from.length;
    if (part.length) {
      this.#kept[kind].push(part);
      this.#waiting += this.#decoder.decode(part, { stream: true });
      if (this.#shown++ < 200 || this.#waiting.length > 16_384 || performance.now() - this.#last > 100) this.tell();
    }
    return from.length;
  }
  tell(): void {
    if (this.#waiting) this.#show(this.#waiting);
    this.#waiting = "";
    this.#last = performance.now();
  }
  get cut(): boolean { return this.#size > this.#most; }
  text(kind: "out" | "err"): string { return lettersOf(this.#kept[kind]); }
}

/** Starts Python while files can still be read. What it gives runs one program after another. */
export async function startPython(at: string, wire: Wire, needs: Record<string, string[]>): Promise<(start: EngineStart) => EngineDone> {
  const { loadPyodide } = await import(/* @vite-ignore */ `${at}/pyodide/pyodide.mjs`) as { loadPyodide: (options: object) => Promise<Pyodide> };
  const python = await loadPyodide({ env: { HOME: "/home" }, checkAPIVersion: false });
  python.FS.mkdirTree("/home/.matplotlib");
  // Without a folder it would unpack into the one that the person's program works in.
  const extractDir = python.runPython("import site; site.getsitepackages()[0]") as string;
  python.registerJsModule("_newharness", { unpack: (name: string) => { python.unpackArchive(wire.ask({ type: "ask", what: "package", name }).bytes, "wheel", { extractDir }); } });
  python.runPython(bootstrap, { filename: "<built-in shell>" });
  const prepare = python.globals.get("prepare");
  const given = python.toPy(needs);
  prepare(given);
  given.destroy();
  const run = python.globals.get("run");

  return ({ args = [], stdin = "", folder, environment, limits }) => {
    const printed = new Printed(limits.outputBytes, (text) => { wire.say({ type: "live", text }); });
    const input = bytesOf(stdin);
    let read = 0;
    python.setStdin({ read: (into) => { const part = input.subarray(read, read + into.length); into.set(part); read += part.length; return part.length; } });
    python.setStdout({ write: (from) => printed.take("out", from) });
    python.setStderr({ write: (from) => printed.take("err", from) });
    const files = new PythonFiles(python.FS, wire.ask, limits.fileBytes);
    const [name, ...rest] = args;
    const values = [rest, environment, files.mount()].map((value) => python.toPy(value));
    const [list, variables, folders] = values;
    let exitCode = run(name, list, folder, variables, folders) as number;
    for (const value of values) value.destroy();
    const before = files.refusals.size;
    files.leave();
    if (files.refusals.size > before) exitCode ||= 1;
    printed.tell();
    let errors = printed.text("err");
    const add = (line: string) => { errors += `${errors && !errors.endsWith("\n") ? "\n" : ""}${lettersOf([new TextEncoder().encode(line)])}\n`; };
    if (exitCode) for (const sentence of files.refusals) add(`[${sentence}]`);
    if (printed.cut) add(`[Output stopped being recorded after ${Math.round(limits.outputBytes / 1024 / 1024)} MB]`);
    return { type: "done", exitCode, output: printed.text("out"), errors, folder, environment: {} };
  };
}
