/** Runs in its own thread with a memory limit, because these files come from anywhere. */
import { parentPort, workerData } from "node:worker_threads";
import { extractText } from "./extract.ts";

const { bytes, name } = workerData as { bytes: Uint8Array; name: string };
extractText(bytes, name).then((result) => parentPort?.postMessage({ result }), (error: unknown) => parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) }));
