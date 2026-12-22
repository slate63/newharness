import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { Extracted } from "./extract.ts";

/** Reads a file's text in a separate thread that is stopped if it takes too long or too much memory. */
export function readFile(bytes: Uint8Array, name: string): Promise<Extracted | { kind: "failed"; reason: string }> {
  return new Promise((resolve) => {
    const worker = new Worker(join(import.meta.dirname, "extract-worker.ts"), { workerData: { bytes, name }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const finish = (value: Extracted | { kind: "failed"; reason: string }) => { clearTimeout(timer); void worker.terminate(); resolve(value); };
    const timer = setTimeout(() => finish({ kind: "failed", reason: "It took too long to read." }), 60_000);
    worker.once("message", (message: { result?: Extracted; error?: string }) => finish(message.result ?? { kind: "failed", reason: message.error ?? "It could not be read." }));
    worker.once("error", (error: unknown) => finish({ kind: "failed", reason: error instanceof Error ? error.message : "It could not be read." }));
    worker.once("exit", () => finish({ kind: "failed", reason: "It could not be read." }));
  });
}
