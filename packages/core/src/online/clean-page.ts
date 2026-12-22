import { join } from "node:path";
import { Worker } from "node:worker_threads";

export type PageInput = { bytes: Uint8Array; kind: "html" | "markdown" | "text"; charset: string | null; address: string; number: number };
export type Cleaned = { ok: true; title: string; date: string | null; text: string; links: string[] } | { ok: false; problem: string };

const atOnce = 2, longestMs = 10_000;
let running = 0;
const waiting: (() => void)[] = [];

/**
 * The text of a page as Markdown, with hidden parts taken out and numbers in the place of addresses. A page is hostile until
 * shown otherwise, so it is read in a thread of its own that ends when it takes too much time or memory.
 */
export async function cleanPage(input: PageInput): Promise<Cleaned> {
  if (running >= atOnce) await new Promise<void>((resolve) => { waiting.push(resolve); });
  else running++;
  return new Promise((resolve) => {
    // The reason is not passed on: it can hold words of the page.
    const failed: Cleaned = { ok: false, problem: "This page could not be read." };
    const free = () => { const next = waiting.shift(); if (next) next(); else running--; };
    let worker: Worker;
    try { worker = new Worker(join(import.meta.dirname, "page-worker.ts"), { workerData: input, env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 } }); }
    catch { free(); resolve(failed); return; }
    const timer = setTimeout(() => finish(failed), longestMs);
    const finish = (result: Cleaned) => { clearTimeout(timer); resolve(result); void worker.terminate(); };
    worker.once("message", finish);
    worker.on("error", () => finish(failed));
    // Only a thread that has really ended makes room for the next one.
    worker.once("exit", () => { finish(failed); free(); });
  });
}
