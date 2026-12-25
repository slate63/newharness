import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import { endSandboxed, type SandboxPolicy, spawnSandboxed } from "@newharness/sandbox";
import { UserError } from "../errors.ts";
import type { TerminalSource } from "../terminals/terminals.ts";

/** Our own programs, as the sandbox sees them. */
const programs = "/usr/local/lib/newharness";
const largestFrame = 1024 * 1024;
/** What was typed and no program took. More than this is dropped. */
const mostTyped = 4 * 1024 * 1024;
const startLimit = 15_000;
const mostSaid = 2000;

const frame = (kind: string, content: Uint8Array): Buffer => {
  const head = Buffer.alloc(5);
  head.write(kind, "latin1");
  head.writeUInt32BE(content.length, 1);
  return Buffer.concat([head, content]);
};

/** Keeps what comes before anybody listens. */
export class Told<T extends unknown[]> {
  #waiting: T[] = [];
  #handler: ((...said: T) => void) | undefined;
  tell(...said: T): void { if (this.#handler) this.#handler(...said); else this.#waiting.push(said); }
  listen(handler: (...said: T) => void): void { this.#handler = handler; for (const said of this.#waiting.splice(0)) handler(...said); }
}

/**
 * Starts a shell on a terminal of its own in the sandbox, and answers once it runs. `over` is awaited when everything it started has ended, and
 * gives a last line for the person, or nothing. It is awaited too when the shell could not start. `heard` gets what is printed, as it comes.
 */
export async function openSandboxed(policy: SandboxPolicy, { cols, rows }: { cols: number; rows: number }, over: () => Promise<string>, heard?: (bytes: Uint8Array) => void): Promise<TerminalSource> {
  const data = new Told<[Uint8Array]>();
  const busy = new Told<[boolean]>();
  const end = new Told<[number | null, string]>();
  const { promise: started, resolve: isStarted, reject: hasFailed } = Promise.withResolvers<void>();
  let child: ChildProcess;
  try {
    // Start files of the workspace are never read: a model or a repository may have written them.
    child = spawnSandboxed(policy, ["/usr/bin/python3", "-I", `${programs}/terminal.py`, String(cols), String(rows), "--", "/bin/bash", "--noprofile", "--rcfile", `${programs}/terminal.rc`, "-i"], "pipe");
  } catch (error) { await over(); throw couldNot(error instanceof Error ? error.message : String(error)); }
  const input = child.stdin as Writable;
  let received: Buffer = Buffer.alloc(0);
  let said = "";
  let code: number | null = null;
  let isRunning = false;
  let isStopped = false;
  const stop = () => endSandboxed(child);

  // It ends between two keys, and then nobody reads them.
  input.on("error", () => undefined);
  child.stderr?.on("data", (chunk: Buffer) => { said = (said + chunk.toString("utf8")).slice(-mostSaid); });
  child.stdout?.on("data", (chunk: Buffer) => {
    received = received.length ? Buffer.concat([received, chunk]) : chunk;
    while (received.length >= 5) {
      const length = received.readUInt32BE(1);
      if (length > largestFrame) { stop(); return; }
      if (received.length < 5 + length) return;
      const kind = String.fromCharCode(received[0] as number);
      const content = received.subarray(5, 5 + length);
      received = received.subarray(5 + length);
      if (!isRunning) { isRunning = true; isStarted(); }
      if (kind === "d") { data.tell(content); heard?.(content); }
      else if (kind === "b") busy.tell(content.toString("latin1") === "1");
      else if (kind === "x" && length === 4) code = content.readInt32BE(0);
    }
  });
  // Output that waits would hold back the end.
  child.once("exit", () => { child.stdout?.resume(); });
  let isOver = false;
  const finish = async (why: string): Promise<void> => {
    if (isOver) return;
    isOver = true;
    clearTimeout(limit);
    let last = "";
    try { last = await over(); } catch (error) { last = `Protected files could not be looked at: ${error instanceof Error ? error.message : String(error)}`; }
    if (last) data.tell(Buffer.from(`\r\n[${last}]\r\n`));
    hasFailed(couldNot(why || "it ended at once"));
    end.tell(code, code === null && !isStopped ? why || "The terminal ended unexpectedly." : "");
  };
  child.once("error", (error) => void finish(error.message));
  child.once("close", () => void finish(said.trim()));
  const limit = setTimeout(() => { said = "it did not answer in time"; stop(); }, startLimit);
  await started;
  clearTimeout(limit);

  return {
    onData: (handler) => data.listen(handler), onBusy: (handler) => busy.listen(handler), onEnd: (handler) => end.listen(handler),
    write: (bytes) => { if (input.writable && input.writableLength < mostTyped) input.write(frame("d", bytes)); },
    resize: (width, height) => {
      const size = Buffer.alloc(4);
      size.writeUInt16BE(width, 0);
      size.writeUInt16BE(height, 2);
      if (input.writable) input.write(frame("r", size));
    },
    pause: () => { if (child.exitCode === null && child.signalCode === null) child.stdout?.pause(); },
    resume: () => { child.stdout?.resume(); },
    end: () => { isStopped = true; stop(); },
  };
}
const couldNot = (reason: string): UserError => new UserError("unavailable", `The terminal could not start: ${reason}`);
