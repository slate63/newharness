import { type ChildProcess, fork } from "node:child_process";
import { join } from "node:path";

export type PageInput = { bytes: Uint8Array; kind: "html" | "markdown" | "text"; charset: string | null; address: string; number: number };
export type Cleaned = { ok: true; title: string; date: string | null; text: string; links: string[] } | { ok: false; problem: string };

const atOnce = 2, longestMs = 10_000;
/** 256 MB, and files can only be read: no network, no other program, nothing written. */
const execArgv = ["--max-old-space-size=256", "--permission", "--allow-fs-read=*"];
let running = 0;
const waiting: (() => void)[] = [];

/**
 * The text of a page as Markdown, with hidden parts taken out and numbers in the place of addresses. A page is hostile until
 * shown otherwise, so it is read in a process of its own that ends when it takes too much time or memory. A thread would not
 * do: when one runs out of memory, Node can end the whole server.
 */
export async function cleanPage(input: PageInput): Promise<Cleaned> {
  if (running >= atOnce) await new Promise<void>((resolve) => { waiting.push(resolve); });
  else running++;
  return new Promise((resolve) => {
    // The reason is not passed on: it can hold words of the page.
    const failed: Cleaned = { ok: false, problem: "This page could not be read." };
    const free = () => { const next = waiting.shift(); if (next) next(); else running--; };
    let child: ChildProcess;
    try { child = fork(join(import.meta.dirname, "page-worker.ts"), [], { execArgv, env: {}, serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] }); }
    catch { free(); resolve(failed); return; }
    const timer = setTimeout(() => finish(failed), longestMs);
    const finish = (result: Cleaned) => { clearTimeout(timer); resolve(result); child.kill("SIGKILL"); };
    child.once("message", (result) => finish(result as Cleaned));
    // Only a process that has really ended, or never began, makes room for the next one.
    child.once("exit", () => { finish(failed); free(); });
    child.on("error", () => { finish(failed); if (child.pid === undefined) free(); });
    child.send(input, () => { /* When it cannot be sent, the process has ended, which is seen above. */ });
  });
}
