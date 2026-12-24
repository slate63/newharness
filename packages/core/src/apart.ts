import { type ChildProcess, fork } from "node:child_process";

/** So many processes for each kind of work. */
export const atOnce = 2;

/** In the image a library keeps other processes from looking into the server's. It goes along; nothing else does. */
const closed = process.env.LD_PRELOAD ? { LD_PRELOAD: process.env.LD_PRELOAD } : {};

/** What became of the work: "late" when its time ran out, "failed" when the process ended without an answer. */
export type Outcome<Result> = { ended: "answered"; result: Result } | { ended: "late" | "failed" };

/**
 * Work on something hostile, done in a process of its own that ends when it takes too much time or memory. A thread would not
 * do: when one runs out of memory, Node can end the whole server. The worker is a file that gets one message and answers with
 * one. It has no surroundings, and files can only be read: no network, no other program, nothing written. Two run at once for
 * each kind of work, and the others wait.
 */
export function apart<Input, Result>(worker: string, { megabytes, longestMs }: { megabytes: number; longestMs: number }): (input: Input) => Promise<Outcome<Result>> {
  const execArgv = [`--max-old-space-size=${megabytes}`, "--permission", "--allow-fs-read=*"];
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (input) => {
    if (running >= atOnce) await new Promise<void>((resolve) => { waiting.push(resolve); });
    else running++;
    return new Promise((resolve) => {
      const free = () => { const next = waiting.shift(); if (next) next(); else running--; };
      let child: ChildProcess;
      try { child = fork(worker, [], { execArgv, env: closed, serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] }); }
      catch { free(); resolve({ ended: "failed" }); return; }
      const timer = setTimeout(() => finish({ ended: "late" }), longestMs);
      const finish = (outcome: Outcome<Result>) => { clearTimeout(timer); resolve(outcome); child.kill("SIGKILL"); };
      child.once("message", (result) => finish({ ended: "answered", result: result as Result }));
      // Only a process that has really ended, or never began, makes room for the next one.
      child.once("exit", () => { finish({ ended: "failed" }); free(); });
      child.on("error", () => { finish({ ended: "failed" }); if (child.pid === undefined) free(); });
      child.send(input as object, () => { /* When it cannot be sent, the process has ended, which is seen above. */ });
    });
  };
}
